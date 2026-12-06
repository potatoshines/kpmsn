"""Tagging agent service: transcript + curated profile in, closed-vocabulary tags out.
The model never sees the catalog and never decides eligibility; it only returns tags with evidence."""
import hmac, json, logging, os, pathlib, re, time
from datetime import datetime, timezone
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

VOCAB = json.loads((pathlib.Path(__file__).parent / "vocabulary.json").read_text())
MODEL = os.environ.get("MODEL", "gemini-3.5-flash-lite")  # the deployed service sets this too; check IDs in the console model list
# Access control. /tag costs money, so it is closed unless ADMIN_CODE is set (fail closed) and every call
# must present it. The public website never calls this service; only the team's admin panel does.
ADMIN_CODE = os.environ.get("ADMIN_CODE", "")
DAILY_LIMIT = int(os.environ.get("DAILY_LIMIT", "300"))  # model calls per UTC day, per running instance
LOCK_AFTER, LOCK_SECONDS = 8, 600  # wrong codes allowed per client before it is locked out for a while
ORIGINS = [o for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o]
MAX_TURNS, MAX_CHARS = 60, 600
PRIORITIES = ("high", "medium", "low")

SYSTEM = f"""You tag a health-plan member's call so a separate program can look up support resources.
Return tags ONLY from this list: {", ".join(VOCAB)}.
Rules:
- source "transcript": only when the MEMBER says or clearly implies the need. Representative lines are never evidence.
- A recurring hassle the member describes in getting care or medicine (for example regular trips across town to the pharmacy, or missing work to reach appointments) clearly implies the matching access need, even if they do not ask for help.
- source "profile": only when the profile data directly shows it.
- Every item needs an evidence quote of 8 words or fewer (member's words or the profile field). No evidence, no tag.
- If the input has "tag_turns", tag only those turns. Other turns are context for meaning: never tag them.
- Set each item's "turn" to the turn its evidence comes from.
- Set each item's "priority": "high" if it is urgent or the member is at risk soon (a shutoff notice, running out of medicine, a bill they cannot pay), "medium" for a real need with no deadline, "low" for a convenience.
- Do not tag a need the member says is already met or is not a problem (for example "I already have a ride to my appointments" or "cost isn't an issue for us").
- Do not guess eligibility. Do not infer conditions the data does not state. Return [] if nothing applies.
- If the member's need is not covered by any tag in the list, return no tag for it. Never substitute a loosely related or general tag (such as community_resource_navigation) for a specific need the list does not cover."""

SCHEMA = {
    "type": "object",
    "properties": {"items": {"type": "array", "items": {
        "type": "object",
        "properties": {
            "tag": {"type": "string"},  # a 143-value enum is rejected by the API; VOCAB is enforced below
            "source": {"type": "string", "enum": ["transcript", "profile"]},
            "turn": {"type": "integer"},
            "evidence": {"type": "string"},
            "priority": {"type": "string", "enum": ["high", "medium", "low"]},
        },
        "required": ["tag", "source", "turn", "evidence", "priority"]}}},
    "required": ["items"],
}

class Turn(BaseModel):
    turn: int
    speaker: str
    text: str = Field(max_length=MAX_CHARS)

class Req(BaseModel):
    transcript: list[Turn] = Field(max_length=MAX_TURNS)
    tag_turns: list[int] = Field(default=[], max_length=MAX_TURNS)  # empty = tag every turn
    profile: dict = {}

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["POST"], allow_headers=["*"])
_client = None

_THINK = [dict(thinking_level="MINIMAL"), dict(thinking_level="LOW"), dict(thinking_budget=0), None]
_think_ok = None  # index of the first thinking setting the model accepted

def _usage(r) -> dict:
    """Token counts Google reports for one call (thinking is billed as output)."""
    u = getattr(r, "usage_metadata", None)
    n = lambda k: int(getattr(u, k, 0) or 0)
    return {"in": n("prompt_token_count"), "out": n("candidates_token_count") + n("thoughts_token_count"),
            "cached": n("cached_content_token_count")}

def call_model(prompt: str) -> str | tuple[str, dict]:
    """The only function that talks to Google. Tests replace it. Returns (text, token usage)."""
    global _client, _think_ok
    from google import genai
    from google.genai import types
    from google.genai.errors import ClientError
    if _client is None:
        _client = genai.Client(enterprise=True)  # reads project/location from env vars
    order = [_think_ok] if _think_ok is not None else range(len(_THINK))
    last = None
    for i in order:
        kw = dict(system_instruction=SYSTEM, temperature=0, response_mime_type="application/json",
                  response_json_schema=SCHEMA, max_output_tokens=1500)
        if _THINK[i]:
            kw["thinking_config"] = types.ThinkingConfig(**_THINK[i])
        try:
            r = _client.models.generate_content(model=MODEL, contents=prompt,
                                                config=types.GenerateContentConfig(**kw))
        except ClientError as e:
            if e.code != 400:
                raise
            logging.warning("thinking option %s rejected: %s", _THINK[i], e)
            last = e
            continue
        if _think_ok is None:
            _think_ok = i
            logging.warning("using thinking option %s", _THINK[i])
        return r.text, _usage(r)
    raise last

# In-memory counters: best effort. They reset when the instance restarts (it scales to zero when idle),
# so they are a second layer. The first layer is the admin code; the hard limits are the Cloud Run
# max-instances setting and the Google Cloud budget and quotas.
_used = {"day": "", "n": 0}
_fails: dict[str, list[float]] = {}

def _client_id(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    # the last entry is the address Google's front end saw; earlier entries can be faked by the caller
    return (fwd.split(",")[-1].strip() or (request.client.host if request.client else "?"))[:64]

def _remaining() -> int:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if _used["day"] != today:
        _used.update(day=today, n=0)
    return max(0, DAILY_LIMIT - _used["n"])

def check_admin(request: Request, code: str) -> None:
    if not ADMIN_CODE:
        raise HTTPException(503, "agent is not configured")
    who, now = _client_id(request), time.time()
    recent = [t for t in _fails.get(who, []) if now - t < LOCK_SECONDS]
    if len(recent) >= LOCK_AFTER:
        _fails[who] = recent
        raise HTTPException(429, "too many wrong codes, try again later")
    if not hmac.compare_digest(code.encode("utf-8"), ADMIN_CODE.encode("utf-8")):
        if len(_fails) > 1000:
            _fails.clear()
        _fails[who] = recent + [now]
        raise HTTPException(401, "wrong admin code")
    _fails.pop(who, None)

@app.post("/auth")
def auth(request: Request, x_admin_code: str = Header(default="")):
    """Checks the code without spending anything; the admin panel uses it to unlock."""
    check_admin(request, x_admin_code)
    return {"ok": True, "remaining": _remaining(), "limit": DAILY_LIMIT, "model": MODEL}

@app.get("/health")
def healthz(): return {"ok": True, "tags": len(VOCAB)}

@app.post("/tag")
def tag(req: Req, request: Request, x_admin_code: str = Header(default="")):
    check_admin(request, x_admin_code)
    if _remaining() <= 0:
        raise HTTPException(429, "daily limit reached")
    _used["n"] += 1
    body = {"transcript": [t.model_dump() for t in req.transcript], "profile": req.profile}
    if req.tag_turns:
        body["tag_turns"] = req.tag_turns
    try:
        out = call_model(json.dumps(body))
        text, usage = out if isinstance(out, tuple) else (out, None)
        data = json.loads(text)
    except Exception as e:  # never leak model errors to the browser
        logging.exception("model call failed")
        raise HTTPException(502, "tagging failed") from e
    ok, items, want = set(VOCAB), [], set(req.tag_turns)
    for i in data.get("items", []):
        t = re.sub(r"[\s-]+", "_", str(i.get("tag", "")).strip().lower())
        if want and i.get("source") == "transcript" and i.get("turn") not in want:
            logging.warning("dropped tag %r for context turn %r", i.get("tag"), i.get("turn"))
        elif t in ok and i.get("evidence"):
            p = str(i.get("priority", "")).strip().lower()
            items.append({**i, "tag": t, "priority": p if p in PRIORITIES else "medium"})
        else:
            logging.warning("dropped tag %r", i.get("tag"))
    return {"items": items, "remaining": _remaining(), "limit": DAILY_LIMIT, "model": MODEL, "usage": usage}
