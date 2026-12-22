"""M5: the review log. Made-up card ids only."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from app.srs.api import PAGE


def review(id, card="e1:itpl", rating=3, at="2026-11-21T20:00:00.000Z", **kw):
    return {"id": id, "card_id": card, "rating": rating, "reviewed_at": at, "mode": "flash", **kw}


def test_empty_log(client):
    assert client.get("/api/reviews").json() == {"reviews": [], "last": 0, "more": False}


def test_store_and_fetch_in_order(client):
    r = client.post("/api/reviews", json={"reviews": [review("a"), review("b", card="e2:plit", rating=1)]})
    assert r.json() == {"stored": 2, "ignored": 0}
    got = client.get("/api/reviews").json()
    assert [x["id"] for x in got["reviews"]] == ["a", "b"]
    assert got["reviews"][1]["rating"] == 1
    assert got["last"] == got["reviews"][1]["seq"]


def test_resending_is_harmless(client):
    client.post("/api/reviews", json={"reviews": [review("a")]})
    r = client.post("/api/reviews", json={"reviews": [review("a"), review("a"), review("c")]})
    assert r.json() == {"stored": 1, "ignored": 2}
    assert [x["id"] for x in client.get("/api/reviews").json()["reviews"]] == ["a", "c"]


def test_the_same_id_twice_in_one_request_is_stored_once(client):
    r = client.post("/api/reviews", json={"reviews": [review("a"), review("a", rating=1), review("b")]})
    assert r.json() == {"stored": 2, "ignored": 1}
    assert [x["id"] for x in client.get("/api/reviews").json()["reviews"]] == ["a", "b"]


def test_the_same_answer_from_several_devices_at_once(client):
    """Requests that all read "not stored yet" before the first of them commits. None may fail on the
    unique id (a 500), and the log holds the answer once."""
    gate = Barrier(4)

    def send():
        gate.wait()
        return client.post("/api/reviews", json={"reviews": [review("same")]}).json()

    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(lambda _: send(), range(4)))
    assert sorted(r["stored"] for r in results) == [0, 0, 0, 1]
    assert [x["id"] for x in client.get("/api/reviews").json()["reviews"]] == ["same"]


def test_rejects_more_than_a_page_in_one_request(client):
    r = client.post("/api/reviews", json={"reviews": [review(f"r{i}") for i in range(PAGE + 1)]})
    assert r.status_code == 422
    assert str(PAGE) in r.json()["detail"]
    assert client.get("/api/reviews").json()["reviews"] == []


def test_rejects_a_date_that_does_not_parse_or_has_no_zone(client):
    """Every device replays reviewed_at, so it has to be an ISO time with a time zone."""
    for at in ["wczoraj wieczorem", "2026-11-21", "2026-11-21T20:00:00", "2026-13-45T20:00:00Z"]:
        assert client.post("/api/reviews", json={"reviews": [review("a", at=at)]}).status_code == 422
    ok = client.post("/api/reviews", json={"reviews": [review("b", at="2026-11-21T20:00:00+01:00")]})
    assert ok.json() == {"stored": 1, "ignored": 0}


def test_only_newer_than_after(client):
    client.post("/api/reviews", json={"reviews": [review("a")]})
    first = client.get("/api/reviews").json()["last"]
    client.post("/api/reviews", json={"reviews": [review("b", answer="la casa", mode="type")]})
    got = client.get(f"/api/reviews?after={first}").json()
    assert [x["id"] for x in got["reviews"]] == ["b"]
    assert got["reviews"][0]["answer"] == "la casa"


def test_rejects_bad_rating(client):
    assert client.post("/api/reviews", json={"reviews": [review("a", rating=5)]}).status_code == 422


def test_a_full_page_in_one_request_is_stored(client):
    # PAGE rows in one multi-row INSERT: more bound parameters than SQLite's default limit would be a failure here
    r = client.post("/api/reviews", json={"reviews": [review(f"r{i}") for i in range(PAGE)]})
    assert r.status_code == 200, r.text
    assert r.json() == {"stored": PAGE, "ignored": 0}
