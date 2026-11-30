"""Deterministic contracts and isolated HTTP integration for tourism and personal snapshots."""

import asyncio
import json
from datetime import datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.api.v1.tourism import get_tourism_routing
from app.clients.osrm_client import OSRMClient
from app.clients.redis_client import RedisCacheClient
from app.core.admin_auth import issue_admin_session_token
from app.core.config import settings
from app.core.database import async_session_factory, close_database_engine
from app.main import app
from app.repositories.tourism_repository import TourismRepository
from app.schemas.tourism import (
    HCMC_TZ,
    DayPlanRequest,
    TourismMetadata,
    TourismPlace,
)
from app.services.routing_service import RoutingService
from app.services.sharing_service import public_snapshot
from app.services.tourism_service import TourismService, schedule


def metadata(*, unit: str = "person", price: int | None = 100, opens: int = 480,
             closes: int = 1200) -> dict:
    today = datetime.now(HCMC_TZ).date().isoformat()
    return {
        "activity": "sightseeing", "interests": ["lịch sử"], "visit_minutes": 30,
        "in_hcmc": True, "source_url": "https://tourism.example/source", "verified_on": today,
        "opening_hours": [{"weekday": day, "opens": opens, "closes": closes} for day in range(7)],
        "price": None if price is None else {"minimum": price, "maximum": price*2,
            "unit": unit, "currency": "VND", "source_url": "https://tourism.example/price",
            "verified_on": today},
    }


def request_data(ids: list[int], **changes: object) -> dict:
    today = datetime.now(HCMC_TZ).date()
    return {"start_place_id": ids[0], "start_at": f"{today}T08:00:00+07:00",
            "people": 3, "budget_vnd": 100000, "available_minutes": 480,
            "required_place_ids": [], "max_visits": 2, **changes}


def routing_handler(request: httpx.Request) -> httpx.Response:
    coords = [[float(value) for value in pair.split(",")]
              for pair in request.url.path.split("/")[-1].split(";")]
    legs = [{"duration": 60, "distance": 100} for _ in coords[1:]]
    return httpx.Response(200, json={"code": "Ok", "routes": [{
        "duration": 60*len(legs), "distance": 100*len(legs), "legs": legs,
        "geometry": {"type": "LineString", "coordinates": coords},
    }]})


async def _seed_places() -> list[int]:
    async with async_session_factory() as session:
        ids = []
        for index in range(6):
            place_id = await session.scalar(text("""
                INSERT INTO places(name,data_source,location) VALUES(:name,'test',
                    ST_SetSRID(ST_MakePoint(:lng,10.77),4326)::geography) RETURNING id
            """), {"name": f"Bảo tàng thử nghiệm {uuid4().hex[:8]} {index}",
                   "lng": 106.7+index*0.001})
            ids.append(place_id)
        await session.commit()
    await close_database_engine()
    return ids


async def _clear_registration_rate_limit() -> None:
    redis_client = RedisCacheClient(settings.redis_url)
    try:
        keys = [
            key
            async for key in redis_client._client.scan_iter(match="ratelimit:v1:registration:*")
        ]
        if keys:
            await redis_client._client.delete(*keys)
    finally:
        await redis_client.close()


@pytest.fixture
def feature_client(monkeypatch: pytest.MonkeyPatch):
    if not (make_url(settings.database_url).database or "").startswith("stopra_test_"):
        pytest.skip("Use script/qa/test_tasks_07_11.py to isolate feature integration writes")
    ids = asyncio.run(_seed_places())
    asyncio.run(_clear_registration_rate_limit())
    monkeypatch.setattr(settings, "admin_username", "tourism-admin")
    monkeypatch.setattr(settings, "admin_password", "test-admin-password")
    monkeypatch.setattr(settings, "admin_session_secret", "tourism-test-session-signing-secret")
    token, _ = issue_admin_session_token("tourism-admin")
    headers = {"Authorization": f"Bearer {token}"}
    transport = httpx.AsyncClient(transport=httpx.MockTransport(routing_handler))
    routing = RoutingService(OSRMClient(base_url="https://osrm.test", http_client=transport))
    app.dependency_overrides[get_tourism_routing] = lambda: routing
    try:
        with TestClient(app) as client:
            for place_id in ids:
                response = client.put(f"/api/v1/admin/tourism/{place_id}", headers=headers,
                                      json={"expected_revision": 0, "metadata": metadata()})
                assert response.status_code == 200, response.text
                response = client.post(f"/api/v1/admin/tourism/{place_id}/publish", headers=headers,
                                       json={"expected_revision": 1})
                assert response.status_code == 200, response.text
            yield client, ids, headers, routing
    finally:
        app.dependency_overrides.pop(get_tourism_routing, None)
        asyncio.run(transport.aclose())
        asyncio.run(_clear_registration_rate_limit())


def _register(client: TestClient) -> dict:
    response = client.post("/api/v1/accounts/register", json={
        "email": f"user-{uuid4().hex}@example.test", "password": "valid-test-password",
    })
    assert response.status_code == 201, response.text
    return response.json()


def _publish(client: TestClient, place_id: int, headers: dict, content: dict) -> None:
    revision = client.get(f"/api/v1/admin/tourism/{place_id}", headers=headers).json()["revision"]
    response = client.put(f"/api/v1/admin/tourism/{place_id}", headers=headers,
                          json={"expected_revision": revision, "metadata": content})
    assert response.status_code == 200, response.text
    response = client.post(f"/api/v1/admin/tourism/{place_id}/publish", headers=headers,
                           json={"expected_revision": revision+1})
    assert response.status_code == 200, response.text


def test_content_permissions_revision_publication_and_provenance(feature_client) -> None:
    client, ids, headers, _ = feature_client
    for invalid_id in (0, -1, 2**70):
        path = f"/api/v1/admin/tourism/{invalid_id}"
        assert client.get(path, headers=headers).status_code == 422
        assert client.put(path, headers=headers, json={
            "expected_revision": 0, "metadata": metadata(),
        }).status_code == 422
        for action in ("publish", "suspend"):
            assert client.post(f"{path}/{action}", headers=headers,
                               json={"expected_revision": 0}).status_code == 422
    assert client.get(f"/api/v1/admin/tourism/{ids[0]}").status_code == 401
    _register(client)
    assert client.get(f"/api/v1/admin/tourism/{ids[0]}").status_code == 401
    old = client.get(f"/api/v1/admin/tourism/{ids[0]}", headers=headers).json()
    changed = metadata(price=500)
    updated = client.put(f"/api/v1/admin/tourism/{ids[0]}", headers=headers,
                         json={"expected_revision": old["revision"], "metadata": changed})
    assert updated.status_code == 200
    assert updated.json()["published"]["price"]["minimum"] == 100
    assert updated.json()["draft"]["price"]["minimum"] == 500
    stale = client.post(f"/api/v1/admin/tourism/{ids[0]}/publish", headers=headers,
                        json={"expected_revision": old["revision"]})
    assert stale.status_code == 409
    assert client.get("/api/v1/tourism/places", params={"q": "%"}).json()["places"] == []
    results = client.get("/api/v1/tourism/places", params={"q": "bao tang thu nghiem"}).json()["places"]
    assert any(place["id"] == ids[0] for place in results)
    assert "confidence" not in results[0]["metadata"]


def test_publish_validates_the_exact_revision_it_will_publish(
    feature_client, monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, ids, headers, _ = feature_client
    original_read = TourismRepository.content
    original = client.get(f"/api/v1/admin/tourism/{ids[0]}", headers=headers).json()
    intervened = False

    async def read_with_concurrent_edit(repository: TourismRepository, place_id: int) -> dict | None:
        nonlocal intervened
        record = await original_read(repository, place_id)
        if record and place_id == ids[0] and not intervened:
            intervened = True
            changed = TourismMetadata.model_validate({**record["draft"], "in_hcmc": False})
            assert await repository.draft(place_id, changed, record["revision"], "other-admin")
        return record

    monkeypatch.setattr(TourismRepository, "content", read_with_concurrent_edit)
    response = client.post(f"/api/v1/admin/tourism/{ids[0]}/publish", headers=headers,
                           json={"expected_revision": original["revision"]+1})
    assert response.status_code == 409
    current = client.get(f"/api/v1/admin/tourism/{ids[0]}", headers=headers).json()
    assert current["published"]["in_hcmc"] is True and current["draft"]["in_hcmc"] is False


def test_multiple_sources_count_as_one_visit_and_accept_null_source_lists(feature_client) -> None:
    client, ids, _headers, _ = feature_client

    async def add_sources() -> str:
        async with async_session_factory() as session:
            for index, source_list in enumerate(([{"license": "CC0-1.0"}], None)):
                await session.execute(text("""
                    INSERT INTO place_sources(source,source_id,place_id,source_release,
                        match_method,properties)
                    VALUES('test',:identity,:place_id,'test','name_distance',CAST(:properties AS jsonb))
                """), {"identity": f"test-source-{uuid4().hex}-{index}", "place_id": ids[1],
                       "properties": json.dumps({"sources": source_list})})
            name = await session.scalar(text("SELECT name FROM places WHERE id=:id"), {"id": ids[1]})
            await session.commit()
            return name

    name = client.portal.call(add_sources)
    catalog = client.get("/api/v1/tourism/places", params={"q": name})
    assert catalog.status_code == 200, catalog.text
    assert len(catalog.json()["places"]) == 1
    assert len(catalog.json()["places"][0]["provenance"]) == 2
    result = client.post("/api/v1/tourism/plan", json=request_data(
        ids, required_place_ids=[ids[1]], max_visits=1,
    ))
    assert result.status_code == 200, result.text
    option = result.json()["alternatives"][0]
    assert len(option["visits"]) == 1 and option["cost"]["known_minimum_vnd"] == 300


@pytest.mark.parametrize("changes", [
    {"start_place_id": 2**70}, {"required_place_ids": [0]}, {"excluded_place_ids": [-1]},
])
def test_place_ids_are_validated_before_database_queries(changes: dict) -> None:
    with pytest.raises(ValidationError):
        DayPlanRequest.model_validate(request_data([1], **changes))


def test_day_schedule_prices_windows_pins_and_alternatives(feature_client) -> None:
    client, ids, headers, _ = feature_client
    _publish(client, ids[1], headers, metadata(unit="person", price=100, opens=540))
    _publish(client, ids[2], headers, metadata(unit="group", price=50))
    payload = request_data(ids, required_place_ids=ids[1:3], end_place_id=ids[0])
    response = client.post("/api/v1/tourism/plan", json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert len(result["alternatives"]) == 1
    option = result["alternatives"][0]
    assert {v["place"]["id"] for v in option["visits"]} == set(ids[1:3])
    assert option["cost"]["known_minimum_vnd"] == 350
    assert option["cost"]["known_maximum_vnd"] == 700
    assert option["cost"]["complete"] is True
    assert option["waiting_seconds"] == 3540
    assert option["elapsed_seconds"] == option["waiting_seconds"]+option["visit_seconds"]+180
    assert option["route"]["ordered_stops"][-1]["id"] == f"end:{ids[0]}"
    assert result["routing_calls"] <= 12
    many = client.post("/api/v1/tourism/plan", json=request_data(ids)).json()
    sets = [frozenset(v["place"]["id"] for v in a["visits"]) for a in many["alternatives"]]
    assert len(sets) >= 2 and len(sets) == len(set(sets))
    assert all(a["route"]["ordered_stops"][0]["id"] == f"origin:{ids[0]}"
               for a in many["alternatives"])
    _publish(client, ids[1], headers, metadata(price=None))
    missing = client.post("/api/v1/tourism/plan", json=payload).json()["alternatives"][0]
    assert missing["cost"]["within_budget"] is None
    assert missing["cost"]["missing_place_ids"] == [ids[1]]
    _publish(client, ids[1], headers, metadata(price=0))
    zero = client.post("/api/v1/tourism/plan", json=payload).json()["alternatives"][0]
    assert zero["cost"]["known_minimum_vnd"] == 50 and zero["cost"]["complete"]
    closed = metadata()
    today = datetime.now(HCMC_TZ).date()
    closed["exceptions"] = {today.isoformat(): []}
    _publish(client, ids[1], headers, closed)
    infeasible = client.post("/api/v1/tourism/plan", json=payload).json()
    assert infeasible["alternatives"] == []
    assert any("giờ" in message for message in infeasible["messages"])


def test_two_owners_snapshot_search_shares_and_replan(feature_client) -> None:
    client, ids, headers, _ = feature_client
    first = _register(client)
    result = client.post("/api/v1/tourism/plan", json=request_data(ids, required_place_ids=ids[1:3])).json()
    save_payload = {"name": "Chuyến Bảo Tàng", "plan_id": result["plan_id"],
                    "plan_token": result["plan_token"], "alternative_id": result["alternatives"][0]["id"]}
    saved_response = client.post("/api/v1/history", json=save_payload)
    assert saved_response.status_code == 201, saved_response.text
    saved = saved_response.json()
    assert "owner_id" not in saved and "plan_token" not in json.dumps(saved)
    history = client.get("/api/v1/history", params={"q": "chuyen bao tang", "limit": 1})
    assert history.status_code == 200, history.text
    assert history.json()["items"][0]["id"] == saved["id"]
    preview = client.get(f"/api/v1/history/{saved['id']}/share-preview").json()
    assert {"schema_version", "visits", "cost", "estimated_schedule", "travel_mode", "notice"} == set(preview)
    assert all("metadata" not in v["place"] and "arrival_at" not in v for v in preview["visits"])
    share = client.post(f"/api/v1/history/{saved['id']}/shares")
    assert share.status_code == 201, share.text
    shared = share.json()
    public_path = "/api/v1" + shared["path"]
    client.post("/api/v1/accounts/logout")
    assert client.get(f"/api/v1/history/{saved['id']}").status_code == 401
    public = client.get(public_path)
    assert public.status_code == 200
    public_text = public.text
    for secret in (first["email"], result["plan_token"], "owner_id", "raw_prompt", "origin:", "geometry"):
        assert secret not in public_text
    assert public.headers["cache-control"] == "no-store"
    assert client.get("/api/v1/shared/invalid").status_code == 404
    _register(client)
    assert client.get(f"/api/v1/history/{saved['id']}").status_code == 404
    assert client.patch(f"/api/v1/history/{saved['id']}", json={"name": "stolen"}).status_code == 404
    assert client.post(f"/api/v1/history/{saved['id']}/shares").status_code == 404
    assert client.delete(f"/api/v1/history/{saved['id']}/shares/{shared['id']}").status_code == 404
    assert client.get("/api/v1/history").json()["items"] == []
    client.post("/api/v1/accounts/logout")
    assert client.post("/api/v1/accounts/login", json={"email": first["email"], "password": "valid-test-password"}).status_code == 200
    _publish(client, ids[1], headers, metadata(price=500))
    old = client.get(f"/api/v1/history/{saved['id']}").json()
    assert old["snapshot"] == saved["snapshot"]
    assert client.get(public_path).json()["snapshot"] == preview
    replanned = client.post(f"/api/v1/history/{saved['id']}/replan", json={"start_at": request_data(ids)["start_at"]})
    assert replanned.status_code == 200, replanned.text
    assert replanned.json()["alternatives"][0]["cost"]["known_minimum_vnd"] != old["snapshot"]["cost"]["known_minimum_vnd"]
    assert client.get(f"/api/v1/history/{saved['id']}").json()["snapshot"] == old["snapshot"]
    assert client.patch(f"/api/v1/history/{saved['id']}", json={"archived": True}).status_code == 200
    assert client.get(public_path).status_code == 404
    client.patch(f"/api/v1/history/{saved['id']}", json={"archived": False})
    assert client.get(public_path).status_code == 404


def test_auth_expiry_origin_validation_and_legacy_data(feature_client) -> None:
    client, _ids, headers, _ = feature_client
    credentials = {"email": f"test-{uuid4().hex}@example.test", "password": "valid-test-password"}
    assert client.post("/api/v1/accounts/register", json=credentials,
                       headers={"Origin": "https://evil.example"}).status_code == 403
    invalid = client.post("/api/v1/accounts/register", json={**credentials, "password": "sensitive"})
    assert invalid.status_code == 422 and "sensitive" not in invalid.text
    assert client.get("/api/v1/history", headers=headers).status_code == 401
    assert client.post("/api/v1/accounts/register", json=credentials).status_code == 201
    assert client.get("/api/v1/trips/00000000-0000-0000-0000-000000000007").status_code == 404
    assert client.get("/api/v1/history", params={"cursor": "bad"}).status_code == 422
    today = datetime.now(HCMC_TZ).date().isoformat()
    result = client.get("/api/v1/history", params={"from_date": today, "to_date": today})
    assert result.status_code == 200, result.text
    async def expire() -> None:
        async with async_session_factory() as session:
            await session.execute(text("UPDATE user_sessions SET expires_at=now()-interval '1 day'"))
            await session.commit()
        await close_database_engine()
    client.portal.call(expire)
    assert client.get("/api/v1/history").status_code == 401
    for _ in range(7):
        assert client.post("/api/v1/accounts/login", json={**credentials, "password": "wrong-password"}).status_code == 401
    assert client.post("/api/v1/accounts/login", json=credentials).status_code == 200


async def test_unreachable_is_not_fallback_but_outage_is_labelled() -> None:
    place = TourismPlace(id=1, name="Test start", lat=10.77, lng=106.7, data_source="test",
                         metadata=TourismMetadata.model_validate(metadata()))
    stop = TourismService._stop(place, "origin", is_start=True)
    end = TourismService._stop(place.model_copy(update={"id": 2, "lng": 106.71}), "poi")
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, json={"code": "NoRoute"})
    )) as client:
        with pytest.raises(ValueError, match="(?i)không tìm thấy"):
            await RoutingService(OSRMClient(base_url="https://osrm.test", http_client=client)) \
                .plan_route([stop, end], preserve_order=True, reject_unreachable=True)
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(503)
    )) as client:
        result = await RoutingService(OSRMClient(base_url="https://osrm.test", http_client=client)) \
            .plan_route([stop, end], preserve_order=True, reject_unreachable=True)
    assert result.routing_mode == "fallback_haversine"
    request = DayPlanRequest.model_validate(request_data([1]))
    alternative, _, _ = schedule(request, [place.model_copy(update={"id": 2})], result, "interests")
    assert alternative is not None and alternative.estimated_schedule
    assert "geometry" not in json.dumps(public_snapshot(alternative))


def test_cursor_pagination_local_dates_missing_prices_and_expired_links(feature_client) -> None:
    client, ids, headers, _ = feature_client
    _register(client)
    expired_price = metadata()
    expired_price["price"]["verified_on"] = (
        datetime.now(HCMC_TZ).date()-timedelta(days=91)
    ).isoformat()
    _publish(client, ids[1], headers, expired_price)
    result = client.post("/api/v1/tourism/plan", json=request_data(ids, required_place_ids=ids[1:3])).json()
    option = result["alternatives"][0]
    assert not option["cost"]["complete"] and option["cost"]["within_budget"] is None
    payload = {"plan_id": result["plan_id"], "plan_token": result["plan_token"],
               "alternative_id": option["id"], "name": "Cùng thời điểm"}
    saved_ids = [client.post("/api/v1/history", json=payload).json()["id"] for _ in range(3)]
    async def same_dates() -> None:
        async with async_session_factory() as session:
            await session.execute(text("""
                UPDATE saved_trips SET created_at='2026-11-26T17:00:00Z'
                WHERE id=ANY(CAST(:ids AS uuid[]))
            """), {"ids": saved_ids})
            await session.commit()
    client.portal.call(same_dates)
    recovered = []
    cursor = None
    for _ in range(3):
        params = {"q": "cung thoi diem", "limit": 1,
                  "from_date": "2026-11-27", "to_date": "2026-11-27"}
        if cursor:
            params["cursor"] = cursor
        page = client.get("/api/v1/history", params=params)
        assert page.status_code == 200, page.text
        recovered += [item["id"] for item in page.json()["items"]]
        cursor = page.json()["next_cursor"]
    assert len(recovered) == len(set(recovered)) == 3 and set(recovered) == set(saved_ids)
    assert cursor is None
    assert client.get("/api/v1/history", params={"q": "%"}).json()["items"] == []
    assert client.get("/api/v1/history", params={"to_date": "2026-11-26"}).json()["items"] == []
    share = client.post(f"/api/v1/history/{saved_ids[0]}/shares").json()
    async def expire_share() -> None:
        async with async_session_factory() as session:
            await session.execute(text("UPDATE trip_shares SET expires_at=now()-interval '1 second' "
                                       "WHERE id=CAST(:id AS uuid)"), {"id": share["id"]})
            await session.commit()
    client.portal.call(expire_share)
    assert client.get("/api/v1"+share["path"]).status_code == 404


class _ReadSession:
    def __init__(self) -> None:
        self.open = True

    async def commit(self) -> None:
        self.open = False

    async def rollback(self) -> None:
        self.open = False

    def in_transaction(self) -> bool:
        return self.open


class _CandidateRepository(TourismRepository):
    def __init__(self, places: list[TourismPlace]) -> None:
        self.session = _ReadSession()
        self.places = places

    async def get_places(self, ids: list[int]) -> list[TourismPlace]:
        return [place for place in self.places if place.id in ids]

    async def candidates(self, start: TourismPlace, limit: int = 30) -> list[TourismPlace]:
        return self.places[:limit]


def _places(count: int = 12) -> list[TourismPlace]:
    return [TourismPlace(id=index+1, name=f"Test place {index+1}", lat=10.77, lng=106.7+index/1000,
                         data_source="test", metadata=TourismMetadata.model_validate(metadata()))
            for index in range(count)]


async def test_bounded_search_preserves_pins_and_releases_read_transaction() -> None:
    repository = _CandidateRepository(_places())
    captured: list[list[str]] = []
    def handler(request: httpx.Request) -> httpx.Response:
        assert repository.session.open is False
        return routing_handler(request)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        class _RecordingRouting(RoutingService):
            async def plan_route(self, stops, **kwargs):
                captured.append([stop.id for stop in stops])
                return await super().plan_route(stops, **kwargs)
        routing = _RecordingRouting(OSRMClient(base_url="https://osrm.test", http_client=client))
        request = DayPlanRequest.model_validate(request_data(
            [1], required_place_ids=[2], end_place_id=3, max_visits=8, available_minutes=30,
        ))
        result = await TourismService(repository, routing).plan(request)
    assert result.routing_calls == 12 and result.incomplete_search and not result.alternatives
    assert all(stops[0] == "origin:1" and stops[-1] == "end:3" and "poi:2" in stops
               for stops in captured)


async def test_timeout_retains_only_finished_alternatives(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.services.tourism_service as module
    monkeypatch.setattr(module, "PLAN_TIMEOUT_SECONDS", 0.1)
    repository = _CandidateRepository(_places(6))
    calls = 0
    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls > 1:
            await asyncio.sleep(2)
        return routing_handler(request)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        routing = RoutingService(OSRMClient(base_url="https://osrm.test", http_client=client))
        result = await asyncio.wait_for(TourismService(repository, routing).plan(
            DayPlanRequest.model_validate(request_data([1])),
        ), timeout=0.5)
    assert len(result.alternatives) == 1 and result.incomplete_search
    assert calls == 2 and result.routing_calls == 2
