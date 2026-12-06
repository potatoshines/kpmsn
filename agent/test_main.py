import json, main
from fastapi.testclient import TestClient

c = TestClient(main.app)
body = {"transcript": [{"turn": 1, "speaker": "member", "text": "I can't afford this bill"}], "profile": {}}
GOOD = {"x-admin-code": "letmein"}


def setup_function(_):
    main.ADMIN_CODE, main.DAILY_LIMIT = "letmein", 3
    main._used.update(day="", n=0)
    main._fails.clear()


def stub(monkeypatch, items):
    monkeypatch.setattr(main, "call_model", lambda p: json.dumps({"items": items}))


def test_filters_and_shapes(monkeypatch):
    stub(monkeypatch, [{"tag": "Payment Difficulty", "source": "transcript", "turn": 1, "evidence": "can't afford"},
                       {"tag": "NOT_A_TAG", "source": "transcript", "evidence": "x"},
                       {"tag": "medical_bills", "source": "transcript", "evidence": ""}])
    r = c.post("/tag", json=body, headers=GOOD)
    assert r.status_code == 200
    j = r.json()
    assert [i["tag"] for i in j["items"]] == ["payment_difficulty"]
    assert j["remaining"] == 2 and j["limit"] == 3 and j["model"] == main.MODEL


def test_model_failure_is_502(monkeypatch):
    monkeypatch.setattr(main, "call_model", lambda p: (_ for _ in ()).throw(RuntimeError("boom")))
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
    monkeypatch.setattr(main, "call_model", lambda p: (calls.append(1), '{"items": []}')[1])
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
    def fake(p):
        seen["prompt"] = json.loads(p)
        return json.dumps({"items": [
            {"tag": "medical_bills", "source": "transcript", "turn": 1, "evidence": "this bill"},
            {"tag": "payment_difficulty", "source": "transcript", "turn": 2, "evidence": "can't pay"},
        ]}), {"in": 900, "out": 40, "cached": 0}
    monkeypatch.setattr(main, "call_model", fake)
    two = {"transcript": body["transcript"] + [{"turn": 2, "speaker": "member", "text": "I can't pay"}],
           "tag_turns": [2], "profile": {}}
    j = c.post("/tag", json=two, headers=GOOD).json()
    assert seen["prompt"]["tag_turns"] == [2]
    assert [i["tag"] for i in j["items"]] == ["payment_difficulty"]
    assert j["usage"] == {"in": 900, "out": 40, "cached": 0}
    c.post("/tag", json=body, headers=GOOD)  # an older client without tag_turns: tag every turn
    assert "tag_turns" not in seen["prompt"]


def test_priority_is_kept_or_defaults_to_medium(monkeypatch):
    stub(monkeypatch, [
        {"tag": "payment_difficulty", "source": "transcript", "turn": 1, "evidence": "can't afford", "priority": "HIGH"},
        {"tag": "medical_bills", "source": "transcript", "turn": 1, "evidence": "this bill", "priority": "urgent!"},
        {"tag": "home_delivery", "source": "transcript", "turn": 1, "evidence": "pharmacy trips"},
    ])
    j = c.post("/tag", json=body, headers=GOOD).json()
    assert [(i["tag"], i["priority"]) for i in j["items"]] == [
        ("payment_difficulty", "high"), ("medical_bills", "medium"), ("home_delivery", "medium")]
