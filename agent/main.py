"""Tagging agent service: transcript in, needs and the resources that match them out.

Three steps, so the cost of a call does not grow with the resource catalog:
1. The model reads the call and describes each need in plain words (plus evidence and a 1-10 urgency).
   Its prompt is fixed: it never sees the catalog, eligibility or links, and does not decide eligibility.
2. Semantic search narrows the catalog to each need's few nearest resources: the need is embedded and
   compared with the catalog's names and descriptions, embedded once per catalog version.
3. A short check call shows the model only those few candidates (name and description) and asks which
   directly help with the need. Similarity knows two texts are about the same topic, not whether one
   helps with the other ("financial assistance" for an electric bill vs. for medical bills); the check
   does. It never grows with the catalog, and when no candidate is near enough it is skipped.
Each match is returned as the tag only that resource has, so the site's tag matching works unchanged."""
import hashlib, hmac, json, logging, os, pathlib, re, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import numpy as np
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

HERE = pathlib.Path(__file__).parent
CATALOG = json.loads((HERE / "vocabulary.json").read_text())  # [{id, name, description, tags, tag}]
VOCAB = sorted({t for r in CATALOG for t in r["tags"]})
# Matching: the check call (CHECK=1, the default) sees a need's CHECK_OPTIONS nearest resources that are
# at least MATCH_FLOOR similar. With CHECK=0, or when the check call fails, resources are kept when at
# least MATCH_MIN similar, within MATCH_MARGIN of the best, at most MATCH_TOP. Tune with
# `npm run evals -- --tune`.
EMBED_MODEL = os.environ.get("EMBED_MODEL", "gemini-embedding-001")
EMBED_DIM = 768
EMBED_LOCATION = os.environ.get("EMBED_LOCATION") or os.environ.get("GOOGLE_CLOUD_LOCATION", "global")
MATCH_MIN = float(os.environ.get("MATCH_MIN", "0.62"))
MATCH_MARGIN = float(os.environ.get("MATCH_MARGIN", "0.06"))
MATCH_TOP = int(os.environ.get("MATCH_TOP", "3"))
CHECK = os.environ.get("CHECK", "1") != "0"
MATCH_FLOOR = float(os.environ.get("MATCH_FLOOR", "0.58"))
CHECK_OPTIONS = int(os.environ.get("CHECK_OPTIONS", "4"))
VECTORS = HERE / "catalog_vectors.npz"  # optional, written by `python main.py embed` for large catalogs
MODEL = os.environ.get("MODEL", "gemini-3.5-flash-lite")  # the deployed service sets this too; check IDs in the console model list
# Access control. /tag costs money, so it is closed unless ADMIN_CODE is set (fail closed) and every call
# must present it. The public website never calls this service; only the team's admin panel does.
ADMIN_CODE = os.environ.get("ADMIN_CODE", "")
DAILY_LIMIT = int(os.environ.get("DAILY_LIMIT", "300"))  # model calls per UTC day, per running instance
LOCK_AFTER, LOCK_SECONDS = 8, 600  # wrong codes allowed per client before it is locked out for a while
ORIGINS = [o for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o]
MAX_TURNS, MAX_CHARS = 60, 600
PRIORITIES = ("high", "medium", "low")

def _score(v) -> int | None:
    """The model's 1-10 urgency score, or None when it is missing or not a whole number in range."""
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f.is_integer() and 1 <= f <= 10 else None

def _priority(score: int | None, label) -> str:
    """high 8-10, medium 4-7, low 1-3. Without a score, the model's own label if valid, else medium."""
    if score is not None:
        return "high" if score >= 8 else "medium" if score >= 4 else "low"
    p = str(label or "").strip().lower()
    return p if p in PRIORITIES else "medium"

SYSTEM = f"""You read a health-plan member's call and work out what the member needs help with, so a separate program can look up support resources.

How to read the call:
- First understand the member's situation from the whole conversation, then decide what they need. Tag needs, not words: a word that also names a service counts only if the member actually has that need.
- A need is a current, unresolved problem the member faces, for themselves or for someone in their care. Something already handled, not a problem, in the past, or belonging to someone outside their care is not a need.
- A need can be stated or clearly implied by what the member describes, even when they do not ask for help. Tag what would help with the problem as the member describes it.
- Only the MEMBER's words are evidence. Representative lines are context, never evidence.
- If you cannot understand what the member is saying, tag nothing.

Output:
- One item per distinct need. "need": the help that would address it, in 10 words or fewer of plain, general words (what kind of support, for whom, for what problem), without names or personal details. It is used to search a support catalog, so describe the help, not the member's exact words.
- "evidence": the member's words the need comes from, 6 words or fewer. No evidence, no item.
- If the input has "tag_turns", report needs only from those turns. Other turns are context for meaning: never report them.
- "already_found" lists needs reported earlier in this call. Do not report one again when the member only repeats or adds detail to it. Report it again only if the turns change what help would address it, or make it more urgent; then give the new description or score. A single turn can hold several needs: report each one, even when the turn also mentions a need already found.
- "turn": the turn the evidence comes from.
- "score": a whole number from 1 to 10 for urgency: how soon and how badly the member is harmed if nothing is done. 8-10 harm is near or already happening, 4-7 a real need with no deadline, 1-3 a convenience or something the member says can wait. Score the needs in a call relative to each other.
- Do not guess eligibility. Do not infer facts the call does not state. Return [] if there is no need."""

CHECK_SYSTEM = """You check which supports would help a health-plan member with needs found on their call.
For each need you get what the member said, a plain description of the need, and a few candidate supports.
Choose a support only if what it offers directly addresses that need. A support meant for a different kind of problem, cost or person, or one that is only loosely related or general, does not. Several may apply; none may apply.
Return every need's "n" with the ids you chose ([] for none)."""

CHECK_SCHEMA = {
    "type": "object",
    "properties": {"choices": {"type": "array", "items": {
        "type": "object",
        "properties": {"n": {"type": "integer"}, "ids": {"type": "array", "items": {"type": "string"}}},
        "required": ["n", "ids"]}}},
    "required": ["choices"],
}

SCHEMA = {
    "type": "object",
    "properties": {"items": {"type": "array", "items": {
        "type": "object",
        "properties": {
            "need": {"type": "string"},  # the help needed, in plain words: the search query
            "turn": {"type": "integer"},
            "evidence": {"type": "string"},
            "score": {"type": "integer"},  # 1-10 urgency; the server derives "priority" from it
        },
        "required": ["need", "turn", "evidence", "score"]}}},
    "required": ["items"],
}

class Turn(BaseModel):
    turn: int
    speaker: str
    text: str = Field(max_length=MAX_CHARS)

class Req(BaseModel):
    transcript: list[Turn] = Field(max_length=MAX_TURNS)
    tag_turns: list[int] = Field(default=[], max_length=MAX_TURNS)  # empty = tag every turn
    profile: dict = {}  # accepted from older clients and ignored: profile data never reaches the model
    known_needs: list[str] = Field(default=[], max_length=30)  # needs found earlier in this call

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["POST"], allow_headers=["*"])
_client = None

# Thinking settings to try, cheapest first; the first one the model accepts is kept per step. The check
# is a short yes/no judgment, so it asks for no thinking at all (thinking is billed as output).
_THINK = {
    "read": [dict(thinking_level="MINIMAL"), dict(thinking_level="LOW"), dict(thinking_budget=0), None],
    "check": [dict(thinking_budget=0), dict(thinking_level="MINIMAL"), dict(thinking_level="LOW"), None],
}
_think_ok: dict[str, int] = {}  # step -> index of the first setting the model accepted

def _usage(r) -> dict:
    """Token counts Google reports for one call (thinking is billed as output)."""
    u = getattr(r, "usage_metadata", None)
    n = lambda k: int(getattr(u, k, 0) or 0)
    return {"in": n("prompt_token_count"), "out": n("candidates_token_count") + n("thoughts_token_count"),
            "thoughts": n("thoughts_token_count"), "cached": n("cached_content_token_count")}

def call_model(prompt: str, system: str | None = None, schema: dict | None = None) -> str | tuple[str, dict]:
    """The only function that talks to the model. Tests replace it. Returns (text, token usage).
    Without system/schema it is the reading step; the check step passes its own."""
    from google.genai import types
    from google.genai.errors import ClientError
    step = "check" if system == CHECK_SYSTEM else "read"
    options = _THINK[step]
    order = [_think_ok[step]] if step in _think_ok else range(len(options))
    last = None
    for i in order:
        kw = dict(system_instruction=system or SYSTEM, temperature=0, response_mime_type="application/json",
                  response_json_schema=schema or SCHEMA, max_output_tokens=1500)
        if options[i]:
            kw["thinking_config"] = types.ThinkingConfig(**options[i])
        try:
            r = _genai().models.generate_content(model=MODEL, contents=prompt,
                                                config=types.GenerateContentConfig(**kw))
        except ClientError as e:
            if e.code != 400:
                raise
            logging.warning("%s: thinking option %s rejected: %s", step, options[i], e)
            last = e
            continue
        if step not in _think_ok:
            _think_ok[step] = i
            logging.warning("%s: using thinking option %s", step, options[i])
        return r.text, _usage(r)
    raise last

def _genai():
    global _client
    from google import genai
    if _client is None:
        _client = genai.Client(enterprise=True)  # reads project/location from env vars
    return _client

_auth = {"creds": None, "lock": threading.Lock(), "batch": None}

def _post_predict(instances: list[dict]) -> list[list[float]]:
    """One call to the model's :predict endpoint, the form this project serves at every location
    (the SDK's embed_content uses :embedContent, which is not served at "global")."""
    import google.auth, google.auth.transport.requests, requests
    with _auth["lock"]:
        if _auth["creds"] is None:
            _auth["creds"], _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        if not _auth["creds"].valid:
            _auth["creds"].refresh(google.auth.transport.requests.Request())
        token = _auth["creds"].token
    project = os.environ.get("GOOGLE_CLOUD_PROJECT", "")
    host = "aiplatform.googleapis.com" if EMBED_LOCATION == "global" else f"{EMBED_LOCATION}-aiplatform.googleapis.com"
    url = (f"https://{host}/v1/projects/{project}/locations/{EMBED_LOCATION}"
           f"/publishers/google/models/{EMBED_MODEL}:predict")
    r = requests.post(url, headers={"Authorization": f"Bearer {token}"}, timeout=20,
                      json={"instances": instances, "parameters": {"outputDimensionality": EMBED_DIM}})
    if r.status_code != 200:
        raise RuntimeError(f"embedding failed: HTTP {r.status_code} {r.text[:300]}")
    return [p["embeddings"]["values"] for p in r.json()["predictions"]]

def embed(texts: list[str], task: str) -> list[list[float]]:
    """The only function that embeds text. Tests replace it. task: RETRIEVAL_QUERY or RETRIEVAL_DOCUMENT.
    Sends all texts in one request when the model accepts that, else one request per text, in parallel."""
    if not texts:
        return []
    inst = [{"content": t, "task_type": task} for t in texts]
    if _auth["batch"] is not False and len(inst) > 1:
        try:
            out = _post_predict(inst)
            if len(out) == len(inst):
                _auth["batch"] = True
                return out
        except RuntimeError as e:
            if _auth["batch"] or "HTTP 400" not in str(e):
                raise
        _auth["batch"] = False  # this model takes one text per request
    with ThreadPoolExecutor(max_workers=8) as pool:
        return [v[0] for v in pool.map(lambda i: _post_predict([i]), inst)]

def doc_text(r: dict) -> str:
    """What a resource is matched on: name, description and the needs its tags name. Never eligibility."""
    return f"{r['name']}. {r.get('description', '')} Helps with: {', '.join(t.replace('_', ' ') for t in r['tags'])}."

def _unit(m) -> np.ndarray:
    m = np.asarray(m, dtype=np.float32)
    return m / np.maximum(np.linalg.norm(m, axis=-1, keepdims=True), 1e-9)

def _catalog_key() -> str:
    return hashlib.sha256(json.dumps([EMBED_MODEL, EMBED_DIM, [doc_text(r) for r in CATALOG]]).encode()).hexdigest()

_catalog_vecs = None
def catalog_vectors() -> np.ndarray:
    """The catalog's embeddings: from catalog_vectors.npz when it matches this catalog, else embedded
    once per instance (one batch of requests on the first call after a cold start)."""
    global _catalog_vecs
    if _catalog_vecs is None:
        vecs = None
        if VECTORS.exists():
            saved = np.load(VECTORS)
            if str(saved["key"]) == _catalog_key():
                vecs = saved["vectors"]
            else:
                logging.warning("catalog_vectors.npz is for another catalog version; embedding again")
        if vecs is None:
            vecs = embed([doc_text(r) for r in CATALOG], "RETRIEVAL_DOCUMENT")
        _catalog_vecs = _unit(vecs)
    return _catalog_vecs

def pick(ranked: list[tuple[str, float]]) -> list[tuple[str, float]]:
    """From (id, similarity) pairs, best first: the matches to suggest (see MATCH_* above).
    scripts/evals.mjs repeats this rule for --tune; keep the two the same."""
    if not ranked or ranked[0][1] < MATCH_MIN:
        return []
    best = ranked[0][1]
    return [(i, s) for i, s in ranked if s >= MATCH_MIN and s >= best - MATCH_MARGIN][:MATCH_TOP]

BY_ID = {r["id"]: r for r in CATALOG}

def check(needs: list[dict]) -> tuple[dict[int, list[str]], dict | None]:
    """The check step: for each need with candidate "options", the ids the model says directly help.
    Returns ({need index: ids}, token usage). Ids not among that need's options are ignored."""
    ask = [{"n": k, "member_said": n["evidence"], "need": n["need"],
            "supports": [{"id": i, "about": f"{BY_ID[i]['name']}: {BY_ID[i].get('description', '')}"}
                         for i, _ in n["options"]]}
           for k, n in enumerate(needs) if n["options"]]
    out = call_model(json.dumps({"needs": ask}), CHECK_SYSTEM, CHECK_SCHEMA)
    text, usage = out if isinstance(out, tuple) else (out, None)
    allowed = {a["n"]: {s["id"] for s in a["supports"]} for a in ask}
    chosen = {}
    for c in json.loads(text)["choices"]:
        k = c.get("n")
        if k in allowed:
            chosen[k] = [i for i in dict.fromkeys(str(x).strip().upper() for x in c.get("ids", [])) if i in allowed[k]]
    if set(chosen) != set(allowed):
        raise ValueError(f"the check answered for needs {sorted(chosen)}, not {sorted(allowed)}")
    return chosen, usage

def _add_usage(a: dict | None, b: dict | None) -> dict | None:
    if not a or not b:
        return a or b
    return {k: a.get(k, 0) + b.get(k, 0) for k in set(a) | set(b)}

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
def healthz(): return {"ok": True, "resources": len(CATALOG), "tags": len(VOCAB)}

@app.post("/tag")
def tag(req: Req, request: Request, x_admin_code: str = Header(default="")):
    check_admin(request, x_admin_code)
    if _remaining() <= 0:
        raise HTTPException(429, "daily limit reached")
    _used["n"] += 1
    body = {"transcript": [t.model_dump() for t in req.transcript]}
    if req.known_needs:
        body["already_found"] = [str(k)[:150] for k in req.known_needs[-20:]]
    if req.tag_turns:
        body["tag_turns"] = req.tag_turns
    try:
        out = call_model(json.dumps(body))
        text, usage = out if isinstance(out, tuple) else (out, None)
        data = json.loads(text)
        want, needs = set(req.tag_turns), []
        for i in data.get("items", []):
            need, ev = str(i.get("need", "")).strip(), str(i.get("evidence", "")).strip()
            if want and i.get("turn") not in want:
                logging.warning("dropped a need for context turn %r", i.get("turn"))
            elif need and ev:
                sc = _score(i.get("score"))
                needs.append({"need": need, "source": "transcript", "turn": i.get("turn"),
                              "evidence": ev, "score": sc, "priority": _priority(sc, i.get("priority"))})
        if needs:
            sims = _unit(embed([n["need"] for n in needs], "RETRIEVAL_QUERY")) @ catalog_vectors().T
    except Exception as e:  # never leak model errors to the browser
        logging.exception("model or embedding call failed")
        raise HTTPException(502, "tagging failed") from e
    for n, row in zip(needs, sims if needs else []):
        order = np.argsort(-row)
        n["candidates"] = [(CATALOG[k]["id"], round(float(row[k]), 4)) for k in order[:5]]  # for tuning
        n["options"] = [(i, sim) for i, sim in n["candidates"][:CHECK_OPTIONS] if sim >= MATCH_FLOOR]
    chosen = None
    if CHECK and any(n["options"] for n in needs):
        try:
            chosen, u = check(needs)
            usage = _add_usage(usage, u)
        except Exception:  # the check is a refinement: without it, the similarity cut-offs decide
            logging.exception("check call failed; using similarity cut-offs")
    items = []
    for k, n in enumerate(needs):
        sim = dict(n["candidates"])
        keep = [(i, sim[i]) for i in chosen.get(k, [])] if chosen is not None else pick(n["candidates"])
        n["chosen"] = [i for i, _ in keep]
        del n["options"]
        for rid, s_ in keep:
            items.append({**{x: v for x, v in n.items() if x not in ("candidates", "chosen")},
                          "support": rid, "tag": BY_ID[rid]["tag"], "sim": s_})
    return {"items": items, "needs": needs, "remaining": _remaining(), "limit": DAILY_LIMIT, "model": MODEL,
            "usage": usage}

if __name__ == "__main__" and sys.argv[1:] == ["embed"]:
    # For a large catalog: embed it once before deploying, so instances load it instead of embedding.
    np.savez_compressed(VECTORS, key=_catalog_key(), vectors=np.asarray(
        embed([doc_text(r) for r in CATALOG], "RETRIEVAL_DOCUMENT"), dtype=np.float32))
    print(f"{len(CATALOG)} resources -> {VECTORS}")
