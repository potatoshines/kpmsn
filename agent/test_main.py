import json, main
import numpy as np
from fastapi.testclient import TestClient

c = TestClient(main.app)
body = {"transcript": [{"turn": 1, "speaker": "member", "text": "I can't afford this bill"}], "profile": {}}
GOOD = {"x-admin-code": "letmein"}
# A stand-in embedder: counts a few words, so tests run offline. It tests the plumbing and the match
# rule, not how good real semantic search is (that is what the evals are for).
WORDS = ["bill", "pay", "food", "caregiver", "delivery", "electric", "plan"]
def fake_embed(texts, task):
    doc = task == "RETRIEVAL_DOCUMENT"  # separate baselines: a text with none of the words matches nothing
    return [[t.lower().count(w) for w in WORDS] + ([0.05, 0] if doc else [0, 0.05]) for t in texts]


def setup_function(_):
    main.ADMIN_CODE, main.DAILY_LIMIT = "letmein", 3
    main._used.update(day="", n=0)
    main._fails.clear()
    main._catalog_vecs = None
    main.MATCH_MIN, main.MATCH_MARGIN, main.MATCH_TOP = 0.5, 0.2, 3
    main.CHECK, main.MATCH_FLOOR, main.CHECK_OPTIONS = True, 0.3, 4


def stub(monkeypatch, items, choose=None):
    """The reading step returns `items`. The check step keeps what `choose(need, option ids)` returns
    (by default every option); a check that raises makes the service fall back to the cut-offs."""
    calls = {"read": 0, "check": 0}
    def fake(p, system=None, schema=None):
        if system == main.CHECK_SYSTEM:
            calls["check"] += 1
            asked = json.loads(p)["needs"]
            pick_ = choose or (lambda need, ids: ids)
            return json.dumps({"choices": [{"n": a["n"], "ids": pick_(a["need"], [x["id"] for x in a["supports"]])}
                                           for a in asked]})
        calls["read"] += 1
        return json.dumps({"items": items})
    monkeypatch.setattr(main, "call_model", fake)
    monkeypatch.setattr(main, "embed", fake_embed)
    return calls


def need(text, turn=1, evidence="x", score=5, **kw):
    return {"need": text, "source": "transcript", "turn": turn, "evidence": evidence, "score": score, **kw}


def test_a_need_becomes_the_tags_of_the_resources_it_matches(monkeypatch):
    stub(monkeypatch, [need("help getting food for the family", score=8),
                       need("", evidence="no need text: dropped"),
                       need("help with food", evidence="")])  # no evidence: dropped
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert {i["support"] for i in j["items"]} >= {"SOC-02"}
    for i in j["items"]:
        r = next(x for x in main.CATALOG if x["id"] == i["support"])
        assert i["tag"] == r["tag"] and i["priority"] == "high" and i["need"] == "help getting food for the family"
    assert len(j["needs"]) == 1 and len(j["needs"][0]["candidates"]) == 5
    assert j["remaining"] == 2 and j["limit"] == 3 and j["model"] == main.MODEL


def test_nothing_near_enough_means_no_tags_and_no_check_call(monkeypatch):
    calls = stub(monkeypatch, [need("repair a wheelchair ramp")])  # shares no word with the stand-in
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert j["items"] == [] and len(j["needs"]) == 1 and j["needs"][0]["chosen"] == []
    assert calls == {"read": 1, "check": 0}


def test_the_check_keeps_only_what_directly_helps(monkeypatch):
    # The stand-in search finds both billing resources for a bill; the check keeps only payment plans,
    # and an id that was not among the options is ignored.
    calls = stub(monkeypatch, [need("a plan to pay a medical bill monthly")],
                 choose=lambda need, ids: [i for i in ids if i == "FIN-08"] + ["SOC-99", "FIN-01x"])
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert [i["support"] for i in j["items"]] == ["FIN-08"] and j["needs"][0]["chosen"] == ["FIN-08"]
    assert calls == {"read": 1, "check": 1}


def test_the_check_can_choose_nothing(monkeypatch):
    stub(monkeypatch, [need("help paying an electric bill")], choose=lambda need, ids: [])
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert j["items"] == [] and len(j["needs"][0]["candidates"]) == 5


def test_a_failed_check_falls_back_to_the_cut_offs(monkeypatch):
    def broken(need, ids):
        raise RuntimeError("check down")
    stub(monkeypatch, [need("help getting food for the family")], choose=broken)
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert "SOC-02" in [i["support"] for i in j["items"]]  # the cut-offs still match food help


def test_check_off_uses_the_cut_offs(monkeypatch):
    calls = stub(monkeypatch, [need("help getting food for the family")], choose=lambda need, ids: [])
    main.CHECK = False
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert "SOC-02" in [i["support"] for i in j["items"]] and calls["check"] == 0


def test_check_tokens_are_added_to_the_usage(monkeypatch):
    def fake(p, system=None, schema=None):
        if system == main.CHECK_SYSTEM:
            ask = json.loads(p)["needs"]
            return json.dumps({"choices": [{"n": a["n"], "ids": []} for a in ask]}), {"in": 300, "out": 10, "cached": 0}
        return json.dumps({"items": [need("help paying a bill")]}), {"in": 900, "out": 40, "cached": 0}
    monkeypatch.setattr(main, "call_model", fake)
    monkeypatch.setattr(main, "embed", fake_embed)
    assert c.post("/tag", json=body, headers=GOOD).json()["usage"] == {"in": 1200, "out": 50, "cached": 0}


def test_the_check_never_sees_eligibility_or_links(monkeypatch):
    seen = []
    def fake(p, system=None, schema=None):
        if system == main.CHECK_SYSTEM:
            seen.append(p)
            return json.dumps({"choices": [{"n": a["n"], "ids": []} for a in json.loads(p)["needs"]]})
        return json.dumps({"items": [need("help paying a medical bill")]})
    monkeypatch.setattr(main, "call_model", fake)
    monkeypatch.setattr(main, "embed", fake_embed)
    c.post("/tag", json=body, headers=GOOD)
    assert seen and "http" not in seen[0] and "Application required" not in seen[0]


def test_pick_keeps_close_matches_above_the_cut_off():
    main.MATCH_MIN, main.MATCH_MARGIN, main.MATCH_TOP = 0.6, 0.05, 2
    assert main.pick([("A", 0.8), ("B", 0.77), ("C", 0.76)]) == [("A", 0.8), ("B", 0.77)]
    assert main.pick([("A", 0.8), ("B", 0.7)]) == [("A", 0.8)]
    assert main.pick([("A", 0.55)]) == []
    assert main.pick([]) == []


def test_model_failure_is_502(monkeypatch):
    monkeypatch.setattr(main, "call_model", lambda p, *a: (_ for _ in ()).throw(RuntimeError("boom")))
    assert c.post("/tag", json=body, headers=GOOD).status_code == 502


def test_embedding_failure_is_502(monkeypatch):
    monkeypatch.setattr(main, "call_model", lambda p, *a: json.dumps({"items": [need("food")]}))
    monkeypatch.setattr(main, "embed", lambda t, k: (_ for _ in ()).throw(RuntimeError("boom")))
    assert c.post("/tag", json=body, headers=GOOD).status_code == 502


def test_closed_without_a_code_and_when_unconfigured(monkeypatch):
    stub(monkeypatch, [])
    assert c.post("/tag", json=body).status_code == 401
    assert c.post("/tag", json=body, headers={"x-admin-code": "nope"}).status_code == 401
    main.ADMIN_CODE = ""  # not configured: even an empty code must not get in
    assert c.post("/tag", json=body).status_code == 503
    assert c.post("/tag", json=body, headers={"x-admin-code": ""}).status_code == 503
    assert c.post("/auth").status_code == 503


def test_wrong_code_never_spends_a_call(monkeypatch):
    calls = []
    monkeypatch.setattr(main, "call_model", lambda p, *a: (calls.append(1), '{"items": []}')[1])
    c.post("/tag", json=body, headers={"x-admin-code": "bad"})
    assert calls == [] and main._used["n"] == 0


def test_daily_limit(monkeypatch):
    stub(monkeypatch, [])
    for _ in range(3):
        assert c.post("/tag", json=body, headers=GOOD).status_code == 200
    r = c.post("/tag", json=body, headers=GOOD)
    assert r.status_code == 429 and "daily" in r.json()["detail"]
    assert c.post("/auth", headers=GOOD).json()["remaining"] == 0  # /auth is free and still works


def test_lockout_after_repeated_wrong_codes(monkeypatch):
    stub(monkeypatch, [])
    for _ in range(main.LOCK_AFTER):
        assert c.post("/auth", headers={"x-admin-code": "bad"}).status_code == 401
    assert c.post("/auth", headers={"x-admin-code": "bad"}).status_code == 429
    assert c.post("/auth", headers=GOOD).status_code == 429  # locked out even with the right code


def test_auth_ok_and_resets_failures(monkeypatch):
    c.post("/auth", headers={"x-admin-code": "bad"})
    r = c.post("/auth", headers=GOOD)
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["limit"] == 3
    assert main._fails == {}


def test_input_limits(monkeypatch):
    stub(monkeypatch, [])
    big = {"transcript": [{"turn": 1, "speaker": "member", "text": "x" * 601}]}
    assert c.post("/tag", json=big, headers=GOOD).status_code == 422
    many = {"transcript": [{"turn": k, "speaker": "member", "text": "x"} for k in range(61)]}
    assert c.post("/tag", json=many, headers=GOOD).status_code == 422


def test_tag_turns_only_tags_the_asked_lines_and_reports_tokens(monkeypatch):
    seen = {}
    def fake(p, system=None, schema=None):
        if system != main.CHECK_SYSTEM:
            seen["prompt"] = json.loads(p)
        if system == main.CHECK_SYSTEM:
            return json.dumps({"choices": [{"n": a["n"], "ids": [x["id"] for x in a["supports"]]} for a in json.loads(p)["needs"]]})
        return json.dumps({"items": [need("help paying a bill", turn=1), need("help paying a bill", turn=2)]}), \
            {"in": 900, "out": 40, "cached": 0}
    monkeypatch.setattr(main, "call_model", fake)
    monkeypatch.setattr(main, "embed", fake_embed)
    two = {"transcript": body["transcript"] + [{"turn": 2, "speaker": "member", "text": "I can't pay"}],
           "tag_turns": [2], "profile": {}}
    j = c.post("/tag", json=two, headers=GOOD).json()
    assert seen["prompt"]["tag_turns"] == [2]
    assert {i["turn"] for i in j["items"]} == {2} and j["items"]
    assert j["usage"] == {"in": 900, "out": 40, "cached": 0}
    c.post("/tag", json=body, headers=GOOD)  # an older client without tag_turns: tag every turn
    assert "tag_turns" not in seen["prompt"]


def test_score_sets_the_priority(monkeypatch):
    stub(monkeypatch, [need("food", score=9), need("food", score=5), need("food", score=2), need("food", score=8.0),
                       need("food", score=11), need("food", score="high"), need("food", score=None, priority="LOW")])
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert [(n["score"], n["priority"]) for n in j["needs"]] == [
        (9, "high"), (5, "medium"), (2, "low"), (8, "high"), (None, "medium"), (None, "medium"), (None, "low")]


def test_prompt_is_fixed_and_never_shows_the_catalog():
    import csv, pathlib
    rows = list(csv.DictReader(open(pathlib.Path(main.__file__).parent.parent / "src/data/kp_resource_opportunity_catalog.csv", encoding="utf-8-sig")))
    for r in rows:
        assert r["resource_name"].strip() not in main.SYSTEM
        assert r["resource_id"].strip() not in main.SYSTEM
    assert "payment_difficulty" not in main.SYSTEM
    assert len(main.SYSTEM) < 3000, "the prompt must not grow with the catalog"


def test_matching_never_uses_eligibility_or_links():
    import csv, pathlib
    rows = {r["resource_id"]: r for r in csv.DictReader(open(pathlib.Path(main.__file__).parent.parent / "src/data/kp_resource_opportunity_catalog.csv", encoding="utf-8-sig"))}
    for r in main.CATALOG:
        text = main.doc_text(r)
        e = rows[r["id"]]["eligibility_description"].strip()
        assert not e or e not in text
        assert "http" not in text


def test_catalog_vectors_file_is_used_only_for_this_catalog(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(main, "embed", lambda t, k: (calls.append(len(t)), fake_embed(t, k))[1])
    monkeypatch.setattr(main, "VECTORS", tmp_path / "v.npz")
    vecs = np.ones((len(main.CATALOG), len(WORDS) + 2), dtype=np.float32)
    np.savez_compressed(main.VECTORS, key=main._catalog_key(), vectors=vecs)
    main.catalog_vectors()
    assert calls == []  # loaded, not embedded
    main._catalog_vecs = None
    np.savez_compressed(main.VECTORS, key="another catalog", vectors=vecs)
    main.catalog_vectors()
    assert calls == [len(main.CATALOG)]  # stale file: embedded again, in one go


def test_every_resource_has_a_tag_only_it_has():
    owners = {}
    for r in main.CATALOG:
        for t in r["tags"]:
            owners.setdefault(t, set()).add(r["id"])
    for r in main.CATALOG:
        assert owners[r["tag"]] == {r["id"]}, r["id"]


def test_embed_batches_or_falls_back_to_one_text_per_request(monkeypatch):
    sent = []
    def one_at_a_time(instances):
        sent.append(len(instances))
        if len(instances) > 1:
            raise RuntimeError("embedding failed: HTTP 400 only one instance allowed")
        return [[float(len(instances[0]["content"]))]]
    monkeypatch.setattr(main, "_post_predict", one_at_a_time)
    main._auth["batch"] = None
    assert main.embed(["a", "bb", "ccc"], "RETRIEVAL_QUERY") == [[1.0], [2.0], [3.0]]
    assert sent[0] == 3 and sorted(sent[1:]) == [1, 1, 1] and main._auth["batch"] is False
    sent.clear()
    main.embed(["a", "bb"], "RETRIEVAL_QUERY")
    assert sent == [1, 1]  # remembered: no batch attempt again
    monkeypatch.setattr(main, "_post_predict", lambda i: (_ for _ in ()).throw(RuntimeError("embedding failed: HTTP 404")))
    main._auth["batch"] = None
    try:
        main.embed(["a", "b"], "RETRIEVAL_QUERY")
        assert False, "a 404 must not be hidden"
    except RuntimeError as e:
        assert "404" in str(e)
    main._auth["batch"] = None


def test_profile_data_never_reaches_the_model(monkeypatch):
    seen = []
    monkeypatch.setattr(main, "call_model", lambda p, *a: (seen.append(p), json.dumps({"items": []}))[1])
    c.post("/tag", json={**body, "profile": {"name": "Maria Alvarez"}}, headers=GOOD)
    assert seen and "Maria" not in seen[0] and "profile" not in json.loads(seen[0])


def test_the_check_asks_for_no_thinking_and_the_reading_step_for_minimal():
    assert main._THINK["check"][0] == {"thinking_budget": 0}
    assert main._THINK["read"][0] == {"thinking_level": "MINIMAL"}


def test_known_needs_reach_the_model_as_already_found(monkeypatch):
    seen = []
    monkeypatch.setattr(main, "call_model", lambda p, *a: (seen.append(json.loads(p)), json.dumps({"items": []}))[1])
    c.post("/tag", json={**body, "known_needs": ["help paying an electric bill", "x" * 400]}, headers=GOOD)
    c.post("/tag", json=body, headers=GOOD)
    assert seen[0]["already_found"] == ["help paying an electric bill", "x" * 150]
    assert "already_found" not in seen[1]
    assert c.post("/tag", json={**body, "known_needs": ["n"] * 31}, headers=GOOD).status_code == 422


def test_prompt_keeps_every_need_in_a_turn_when_skipping_repeats():
    # Skipping repeats must not hide a new need that shares a line with an old one.
    assert "already_found" in main.SYSTEM and "A single turn can hold several needs" in main.SYSTEM
