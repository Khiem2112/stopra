"""Unit tests for OSRM routing client, multi-stop ordering, and Haversine fallback."""

import httpx
import pytest

from app.clients.osrm_client import OSRMClient
from app.schemas.routing import RoutableStop
from app.services.routing_service import (
    RoutingService,
    RoutingValidationError,
    haversine_distance_meters,
)


def _hcmc_stops() -> list[RoutableStop]:
    """Sample Ho Chi Minh City landmarks in District 1, District 3, and Binh Thanh."""
    return [
        RoutableStop(
            id="ben-thanh",
            label="Chợ Bến Thành",
            lat=10.7725,
            lng=106.6980,
            is_start=True,
        ),
        RoutableStop(
            id="landmark-81",
            label="Landmark 81",
            lat=10.7950,
            lng=106.7218,
        ),
        RoutableStop(
            id="notre-dame",
            label="Nhà thờ Đức Bà",
            lat=10.7798,
            lng=106.6990,
        ),
        RoutableStop(
            id="hang-xanh",
            label="Ngã tư Hàng Xanh",
            lat=10.8012,
            lng=106.7113,
        ),
    ]


async def test_two_stop_route_uses_osrm_route_endpoint_and_lon_lat_order() -> None:
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "distance": 1240.5,
                        "duration": 215.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.698, 10.7725],
                                [106.6986, 10.7761],
                                [106.699, 10.7798],
                            ],
                        },
                        "legs": [{"distance": 1240.5, "duration": 215.0}],
                    }
                ],
                "waypoints": [{}, {}],
            },
        )

    stops = [
        RoutableStop(id="start", label="Chợ Bến Thành", lat=10.7725, lng=106.6980),
        RoutableStop(id="dest", label="Nhà thờ Đức Bà", lat=10.7798, lng=106.6990),
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = OSRMClient(base_url="http://osrm.local", http_client=http_client)
        service = RoutingService(osrm_client=client)
        result = await service.plan_route(stops)

    assert len(captured_requests) == 1
    req = captured_requests[0]
    assert req.url.path == "/route/v1/driving/106.698,10.7725;106.699,10.7798"
    assert req.url.params["overview"] == "full"
    assert req.url.params["geometries"] == "geojson"
    assert req.url.params["steps"] == "false"

    assert result.routing_mode == "osrm"
    assert result.warning is None
    assert result.total_distance_meters == 1240.5
    assert result.total_duration_seconds == 215.0
    assert result.geometry.type == "LineString"
    assert result.geometry.coordinates[0] == [106.698, 10.7725]
    assert [stop.id for stop in result.ordered_stops] == ["start", "dest"]
    assert [stop.order_index for stop in result.ordered_stops] == [1, 2]
    assert result.ordered_stops[0].is_start is True
    assert result.ordered_stops[1].is_end is True
    assert len(result.legs) == 1
    assert result.legs[0].from_stop_id == "start"
    assert result.legs[0].to_stop_id == "dest"


async def test_multi_stop_trip_optimizes_order_without_pinned_end() -> None:
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        # Input order: ben-thanh (0), landmark-81 (1), notre-dame (2), hang-xanh (3).
        # Optimal trip order: ben-thanh -> notre-dame -> hang-xanh -> landmark-81.
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "trips": [
                    {
                        "distance": 6250.0,
                        "duration": 940.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.698, 10.7725],
                                [106.699, 10.7798],
                                [106.7113, 10.8012],
                                [106.7218, 10.795],
                            ],
                        },
                        "legs": [
                            {"distance": 1100.0, "duration": 180.0},
                            {"distance": 3200.0, "duration": 460.0},
                            {"distance": 1950.0, "duration": 300.0},
                        ],
                    }
                ],
                "waypoints": [
                    {"trips_index": 0, "waypoint_index": 0},
                    {"trips_index": 0, "waypoint_index": 3},
                    {"trips_index": 0, "waypoint_index": 1},
                    {"trips_index": 0, "waypoint_index": 2},
                ],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(_hcmc_stops())

    req = captured_requests[0]
    assert req.url.path.startswith("/trip/v1/driving/")
    assert req.url.params["source"] == "first"
    assert req.url.params["roundtrip"] == "false"
    assert req.url.params["destination"] == "any"

    assert result.routing_mode == "osrm"
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "notre-dame",
        "hang-xanh",
        "landmark-81",
    ]
    assert [stop.order_index for stop in result.ordered_stops] == [1, 2, 3, 4]
    assert [(leg.from_stop_id, leg.to_stop_id) for leg in result.legs] == [
        ("ben-thanh", "notre-dame"),
        ("notre-dame", "hang-xanh"),
        ("hang-xanh", "landmark-81"),
    ]


async def test_multi_stop_trip_locks_pinned_final_destination_last() -> None:
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        # Prepared order sent to OSRM places pinned end ("notre-dame") at index 3.
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "trips": [
                    {
                        "distance": 8100.0,
                        "duration": 1150.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.698, 10.7725],
                                [106.7113, 10.8012],
                                [106.7218, 10.795],
                                [106.699, 10.7798],
                            ],
                        },
                        "legs": [
                            {"distance": 3500.0, "duration": 500.0},
                            {"distance": 1800.0, "duration": 260.0},
                            {"distance": 2800.0, "duration": 390.0},
                        ],
                    }
                ],
                "waypoints": [
                    {"trips_index": 0, "waypoint_index": 0},
                    {"trips_index": 0, "waypoint_index": 2},
                    {"trips_index": 0, "waypoint_index": 1},
                    {"trips_index": 0, "waypoint_index": 3},
                ],
            },
        )

    stops = [
        RoutableStop(id="ben-thanh", label="Chợ Bến Thành", lat=10.7725, lng=106.6980, is_start=True),
        RoutableStop(id="notre-dame", label="Nhà thờ Đức Bà", lat=10.7798, lng=106.6990, is_end=True),
        RoutableStop(id="landmark-81", label="Landmark 81", lat=10.7950, lng=106.7218),
        RoutableStop(id="hang-xanh", label="Ngã tư Hàng Xanh", lat=10.8012, lng=106.7113),
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops)

    req = captured_requests[0]
    assert req.url.params["source"] == "first"
    assert req.url.params["destination"] == "last"
    assert req.url.params["roundtrip"] == "false"
    assert req.url.path.endswith(";106.699,10.7798")

    assert result.routing_mode == "osrm"
    assert result.ordered_stops[0].id == "ben-thanh"
    assert result.ordered_stops[-1].id == "notre-dame"
    assert result.ordered_stops[-1].is_end is True
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "hang-xanh",
        "landmark-81",
        "notre-dame",
    ]


async def test_multi_stop_roundtrip_returns_to_starting_stop() -> None:
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "trips": [
                    {
                        "distance": 7400.0,
                        "duration": 1080.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.698, 10.7725],
                                [106.699, 10.7798],
                                [106.7218, 10.795],
                                [106.698, 10.7725],
                            ],
                        },
                        "legs": [
                            {"distance": 1100.0, "duration": 180.0},
                            {"distance": 3100.0, "duration": 450.0},
                            {"distance": 3200.0, "duration": 450.0},
                        ],
                    }
                ],
                "waypoints": [
                    {"trips_index": 0, "waypoint_index": 0},
                    {"trips_index": 0, "waypoint_index": 2},
                    {"trips_index": 0, "waypoint_index": 1},
                ],
            },
        )

    stops = _hcmc_stops()[:3]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops, roundtrip=True)

    req = captured_requests[0]
    assert req.url.params["source"] == "first"
    assert req.url.params["roundtrip"] == "true"
    assert "destination" not in req.url.params

    assert result.routing_mode == "osrm"
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "notre-dame",
        "landmark-81",
        "ben-thanh",
    ]
    assert result.ordered_stops[0].is_start is True
    assert result.ordered_stops[-1].is_end is True
    assert len(result.legs) == 3


async def test_osrm_timeout_triggers_deterministic_haversine_fallback_preserving_pinned_end() -> None:
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("OSRM timed out", request=request)

    stops = [
        RoutableStop(id="ben-thanh", label="Chợ Bến Thành", lat=10.7725, lng=106.6980, is_start=True),
        RoutableStop(id="landmark-81", label="Landmark 81", lat=10.7950, lng=106.7218),
        RoutableStop(id="notre-dame", label="Nhà thờ Đức Bà", lat=10.7798, lng=106.6990),
        RoutableStop(
            id="tao-dan",
            label="Công viên Tao Đàn",
            lat=10.7745,
            lng=106.6928,
            is_end=True,
        ),
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout_handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(
                base_url="http://osrm.local",
                timeout_seconds=0.5,
                http_client=http_client,
            )
        )
        result = await service.plan_route(stops, request_id="req-timeout-01")

    assert result.routing_mode == "fallback_haversine"
    assert result.warning is not None
    assert "straight-line" in result.warning.lower()

    # From ben-thanh, nearest unpinned stop is notre-dame, then landmark-81, then pinned tao-dan.
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "notre-dame",
        "landmark-81",
        "tao-dan",
    ]
    assert [stop.order_index for stop in result.ordered_stops] == [1, 2, 3, 4]
    assert result.geometry.type == "LineString"
    assert result.geometry.coordinates == [
        [106.698, 10.7725],
        [106.699, 10.7798],
        [106.7218, 10.795],
        [106.6928, 10.7745],
    ]
    assert result.total_distance_meters > 0
    assert result.total_duration_seconds > 0
    assert len(result.legs) == 3

    expected_first_leg = round(
        haversine_distance_meters(10.7725, 106.6980, 10.7798, 106.6990),
        2,
    )
    assert result.legs[0].distance_meters == expected_first_leg


@pytest.mark.parametrize("status_code", [500, 503])
async def test_osrm_http_5xx_triggers_haversine_fallback_without_raising(
    status_code: int,
) -> None:
    def server_error_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text="Service Unavailable")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(server_error_handler)
    ) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(_hcmc_stops())

    assert result.routing_mode == "fallback_haversine"
    assert result.warning is not None
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "notre-dame",
        "hang-xanh",
        "landmark-81",
    ]
    assert len(result.legs) == 3


async def test_haversine_tie_breaking_is_deterministic() -> None:
    def error_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    # Symmetric stops equidistant from origin; original order must break ties deterministically.
    stops = [
        RoutableStop(id="origin", label="Origin", lat=10.7700, lng=106.7000, is_start=True),
        RoutableStop(id="east", label="East", lat=10.7700, lng=106.7100),
        RoutableStop(id="west", label="West", lat=10.7700, lng=106.6900),
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(error_handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        first = await service.plan_route(stops)
        second = await service.plan_route(stops)

    assert [stop.id for stop in first.ordered_stops] == ["origin", "east", "west"]
    assert first.model_dump() == second.model_dump()


async def test_stop_count_validation_rejects_fewer_than_two_and_more_than_fifteen() -> None:
    service = RoutingService(osrm_client=OSRMClient(base_url="http://osrm.local"))

    with pytest.raises(RoutingValidationError):
        await service.plan_route(
            [RoutableStop(id="only-one", label="Single", lat=10.7725, lng=106.6980)]
        )

    sixteen_stops = [
        RoutableStop(
            id=f"stop-{idx}",
            label=f"Stop {idx}",
            lat=10.77 + idx * 0.001,
            lng=106.69 + idx * 0.001,
        )
        for idx in range(16)
    ]
    with pytest.raises(RoutingValidationError):
        await service.plan_route(sixteen_stops)


async def test_osrm_health_check_reports_true_and_false_cleanly() -> None:
    def ok_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"code": "Ok", "routes": []})

    def fail_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Connection refused", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as ok_client:
        assert await OSRMClient(base_url="http://osrm.local", http_client=ok_client).check_health()

    async with httpx.AsyncClient(transport=httpx.MockTransport(fail_handler)) as fail_client:
        assert (
            await OSRMClient(base_url="http://osrm.local", http_client=fail_client).check_health()
            is False
        )


async def test_osrm_non_ok_code_and_pin_end_kwarg_fallback_cleanly() -> None:
    captured_requests: list[httpx.Request] = []

    def no_trips_handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(200, json={"code": "NoTrips", "message": "Impossible route"})

    stops = _hcmc_stops()
    async with httpx.AsyncClient(transport=httpx.MockTransport(no_trips_handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops, pin_end=True)

    assert captured_requests[0].url.params["destination"] == "last"
    assert result.routing_mode == "fallback_haversine"
    assert result.warning is not None
    assert result.ordered_stops[0].id == "ben-thanh"
    assert result.ordered_stops[-1].id == "hang-xanh"


async def test_osrm_invalid_boolean_distance_falls_back_instead_of_raising() -> None:
    def bad_metric_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "distance": True,
                        "duration": 100.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [[106.698, 10.7725], [106.699, 10.7798]],
                        },
                        "legs": [{"distance": 500.0, "duration": 100.0}],
                    }
                ],
                "waypoints": [{}, {}],
            },
        )

    stops = _hcmc_stops()[:2]
    async with httpx.AsyncClient(transport=httpx.MockTransport(bad_metric_handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops)

    assert result.routing_mode == "fallback_haversine"
    assert result.warning is not None


async def test_preserve_order_uses_osrm_route_endpoint_and_keeps_exact_sequence() -> None:
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "distance": 9120.0,
                        "duration": 1320.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.698, 10.7725],
                                [106.7218, 10.795],
                                [106.699, 10.7798],
                                [106.7113, 10.8012],
                            ],
                        },
                        "legs": [
                            {"distance": 4200.0, "duration": 600.0},
                            {"distance": 2600.0, "duration": 380.0},
                            {"distance": 2320.0, "duration": 340.0},
                        ],
                    }
                ],
                "waypoints": [{}, {}, {}, {}],
            },
        )

    stops = _hcmc_stops()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops, pin_end=True, preserve_order=True)

    assert len(captured_requests) == 1
    assert captured_requests[0].url.path.startswith("/route/v1/driving/")
    assert result.routing_mode == "osrm"
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "landmark-81",
        "notre-dame",
        "hang-xanh",
    ]
    assert [stop.order_index for stop in result.ordered_stops] == [1, 2, 3, 4]


async def test_osrm_failure_with_preserve_order_keeps_exact_sequence_and_fallback_label() -> None:
    def outage_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("OSRM unavailable", request=request)

    # Without preserve_order, nearest-neighbor from ben-thanh would visit notre-dame before landmark-81.
    stops = _hcmc_stops()
    async with httpx.AsyncClient(transport=httpx.MockTransport(outage_handler)) as http_client:
        service = RoutingService(
            osrm_client=OSRMClient(base_url="http://osrm.local", http_client=http_client)
        )
        result = await service.plan_route(stops, pin_end=True, preserve_order=True)

    assert result.routing_mode == "fallback_haversine"
    assert result.warning is not None
    assert "straight-line" in result.warning.lower()
    assert [stop.id for stop in result.ordered_stops] == [
        "ben-thanh",
        "landmark-81",
        "notre-dame",
        "hang-xanh",
    ]
    assert [(leg.from_stop_id, leg.to_stop_id) for leg in result.legs] == [
        ("ben-thanh", "landmark-81"),
        ("landmark-81", "notre-dame"),
        ("notre-dame", "hang-xanh"),
    ]
    assert result.geometry.coordinates == [
        [106.698, 10.7725],
        [106.7218, 10.795],
        [106.699, 10.7798],
        [106.7113, 10.8012],
    ]


