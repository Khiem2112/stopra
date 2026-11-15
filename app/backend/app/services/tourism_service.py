"""Deterministic bounded scheduling using verified content and actual routing legs."""

import asyncio
import hashlib
import math
from datetime import datetime, time, timedelta
from typing import Literal

from app.repositories.tourism_repository import TourismRepository
from app.schemas.routing import RoutableStop, RoutePlanResult
from app.schemas.tourism import (
    HCMC_TZ,
    CostEstimate,
    DayAlternative,
    DayPlanRequest,
    DayPlanResponse,
    ScheduledVisit,
    TourismMetadata,
    TourismPlace,
)
from app.services.routing_service import (
    RoutingService,
    RoutingValidationError,
    haversine_distance_meters,
)

Strategy = Literal["interests", "saving", "less_travel"]
PLAN_TIMEOUT_SECONDS = 15.0


def fresh(verified_on: object, travel_at: datetime) -> bool:
    today = datetime.now(HCMC_TZ).date()
    return isinstance(verified_on, type(today)) and verified_on <= today and (
        max(today, travel_at.date()) - verified_on
    ).days <= 90


def content_is_usable(metadata: TourismMetadata, start_at: datetime) -> bool:
    return metadata.in_hcmc and bool(metadata.opening_hours or metadata.exceptions) \
        and fresh(metadata.verified_on, start_at)


def schedule(
    request: DayPlanRequest, visits: list[TourismPlace], route: RoutePlanResult, strategy: Strategy,
) -> tuple[DayAlternative | None, int | None, str]:
    """Validate every visit window and cost after routing, including wait and final leg."""
    current = request.start_at
    deadline = current + timedelta(minutes=request.available_minutes)
    if deadline.date() != current.date():
        return None, None, "Lịch phải kết thúc trong cùng ngày tại TP.HCM. Hãy giảm thời gian."
    scheduled: list[ScheduledVisit] = []
    minimum = maximum = 0
    missing: list[int] = []
    waiting = visit_seconds = 0.0
    for index, place in enumerate(visits):
        current += timedelta(seconds=math.ceil(route.legs[index].duration_seconds))
        arrival = current
        metadata = place.metadata
        windows = metadata.exceptions.get(current.date(), metadata.opening_hours)
        windows = sorted((w for w in windows if w.weekday == current.weekday()),
                         key=lambda w: (w.opens, w.closes))
        base = datetime.combine(request.start_at.date(), time.min, HCMC_TZ)
        duration = timedelta(minutes=metadata.visit_minutes)
        chosen = next((max(current, base + timedelta(minutes=w.opens)) for w in windows
                       if max(current, base + timedelta(minutes=w.opens)) + duration
                       <= base + timedelta(minutes=w.closes)), None)
        if chosen is None:
            return None, place.id, f"{place.name}: không đủ khung giờ mở cửa."
        ends = chosen + duration
        if ends > deadline:
            return None, place.id, "Vượt thời gian. Hãy giảm điểm ghim hoặc tăng thời gian trong ngày."
        price = metadata.price
        if price is not None and not fresh(price.verified_on, request.start_at):
            price = None
        multiplier = request.people if price and price.unit == "person" else 1
        low = price.minimum * multiplier if price else None
        high = price.maximum * multiplier if price else None
        if price is None:
            missing.append(place.id)
        else:
            minimum += low or 0
            maximum += high or 0
        wait = (chosen - arrival).total_seconds()
        scheduled.append(ScheduledVisit(
            place=place, arrival_at=arrival, starts_at=chosen, ends_at=ends,
            waiting_seconds=wait, price=price, group_minimum_vnd=low, group_maximum_vnd=high,
        ))
        waiting += wait
        visit_seconds += duration.total_seconds()
        current = ends
    if request.end_place_id is not None:
        current += timedelta(seconds=math.ceil(route.legs[-1].duration_seconds))
    if current > deadline:
        return None, None, "Không đủ thời gian tới điểm cuối. Hãy giảm điểm ghim hoặc tăng thời gian."
    if maximum > request.budget_vnd:
        return None, None, "Các khoản đã có giá vượt ngân sách. Hãy tăng ngân sách hoặc bỏ điểm ghim."
    matches = sum(len(set(place.metadata.interests) & set(request.interests)) for place in visits)
    reasons = [f"Có {matches} lượt khớp sở thích từ nội dung đã duyệt."]
    if strategy == "saving":
        reasons.append("Ưu tiên cận trên giá đã xác minh; không bảo đảm rẻ nhất toàn bộ địa điểm.")
    if strategy == "less_travel":
        reasons.append("Ưu tiên địa điểm gần; thời gian trên tuyến được tính lại bằng bộ định tuyến.")
    if missing:
        reasons.append("Chưa đủ giá: không thể khẳng định tổng đầy đủ nằm trong ngân sách.")
    if route.routing_mode == "fallback_haversine":
        reasons.append("Tuyến thẳng dự phòng: lịch là ước lượng, chưa bảo đảm thời gian đường bộ.")
    identity = ",".join(str(place.id) for place in visits)
    return DayAlternative(
        id=hashlib.sha256(identity.encode()).hexdigest()[:20], strategy=strategy, reasons=reasons,
        visits=scheduled, route=route,
        cost=CostEstimate(known_minimum_vnd=minimum, known_maximum_vnd=maximum,
                          missing_place_ids=missing, complete=not missing,
                          within_budget=None if missing else True, people=request.people),
        ends_at=current, elapsed_seconds=(current-request.start_at).total_seconds(),
        waiting_seconds=waiting, visit_seconds=visit_seconds, preference_matches=matches,
        estimated_schedule=route.routing_mode == "fallback_haversine",
    ), None, ""


class TourismService:
    def __init__(self, repository: TourismRepository, routing: RoutingService) -> None:
        self.repository = repository
        self.routing = routing

    async def plan(self, request: DayPlanRequest) -> DayPlanResponse:
        response = DayPlanResponse(alternatives=[], messages=[])
        deadline = asyncio.get_running_loop().time() + PLAN_TIMEOUT_SECONDS
        try:
            async with asyncio.timeout_at(deadline):
                ids = [request.start_place_id, *request.required_place_ids]
                if request.end_place_id:
                    ids.append(request.end_place_id)
                fixed = {place.id: place for place in await self.repository.get_places(ids)}
                if any(i not in fixed or not fixed[i].metadata.in_hcmc for i in ids):
                    response.messages.append(
                        "Điểm đầu/cuối/ghim chưa được xuất bản hoặc đã ngừng hoạt động. "
                        "Hãy chọn địa điểm đã xác minh tại TP.HCM."
                    )
                    return response
                origin = fixed[request.start_place_id]
                candidates = await self.repository.candidates(origin)
                # Release the read transaction before any OSRM HTTP request.
                await self.repository.session.commit()
                candidates_by_id = {p.id: p for p in candidates}
                candidates_by_id.update(fixed)
                eligible = [p for p in candidates_by_id.values()
                            if p.id not in {request.start_place_id, request.end_place_id}
                            and p.id not in request.excluded_place_ids
                            and content_is_usable(p.metadata, request.start_at)]
                eligible_by_id = {p.id: p for p in eligible}
                if any(i not in eligible_by_id for i in request.required_place_ids):
                    response.messages.append(
                        "Điểm ghim thiếu giờ mở cửa/thời lượng hợp lệ hoặc dữ liệu quá 90 ngày. "
                        "Hãy xác minh nội dung hoặc bỏ ghim."
                    )
                    return response
                eligible = [eligible_by_id[i] for i in request.required_place_ids] + [
                    p for p in eligible if p.id not in request.required_place_ids
                ][:max(0, 30-len(request.required_place_ids))]
                if not eligible:
                    response.messages.append(
                        "Chưa có địa điểm du lịch đủ dữ liệu đã duyệt. "
                        "Admin cần bổ sung nội dung, giờ mở cửa và nguồn xác minh qua API."
                    )
                    return response
                seen: set[frozenset[int]] = set()
                for strategy in ("interests", "saving", "less_travel"):
                    optional = [p for p in eligible if p.id not in request.required_place_ids]
                    optional.sort(key=lambda p: self._rank(p, origin, request, strategy))
                    # Shift optional choices to explore genuinely different sets on tied rankings.
                    shift = len(response.alternatives)
                    if optional and shift:
                        optional = optional[shift % len(optional):] + optional[:shift % len(optional)]
                    selected = [eligible_by_id[i] for i in request.required_place_ids]
                    selected += optional[:max(0, request.max_visits-len(selected))]
                    for _ in range(4):
                        if not selected or response.routing_calls >= 12:
                            break
                        selected = self._order(selected, origin, request.start_at)
                        route_stops = [self._stop(origin, "origin", is_start=True)]
                        route_stops += [self._stop(p, "poi") for p in selected]
                        if request.end_place_id:
                            route_stops.append(self._stop(fixed[request.end_place_id], "end",
                                                          is_end=True))
                        response.routing_calls += 1
                        failed_id = None
                        try:
                            route = await self.routing.plan_route(
                                route_stops, preserve_order=True, reject_unreachable=True,
                            )
                            result, failed_id, reason = schedule(request, selected, route, strategy)
                        except RoutingValidationError:
                            result, reason = None, "Có điểm không thể đi tới bằng graph ô tô hiện tại."
                        if result:
                            key = frozenset(p.id for p in selected)
                            if key not in seen:
                                seen.add(key)
                                response.alternatives.append(result)
                            break
                        if reason not in response.messages:
                            response.messages.append(reason)
                        removable = [p for p in selected if p.id not in request.required_place_ids]
                        if not removable:
                            break
                        removed = next((p for p in removable if p.id == failed_id), removable[-1])
                        selected = [p for p in selected if p.id != removed.id]
                response.incomplete_search = response.routing_calls >= 12
        except TimeoutError:
            response.incomplete_search = True
        finally:
            if self.repository.session.in_transaction():
                await self.repository.session.rollback()
        if len(response.alternatives) < 3:
            response.messages.append(
                "Tìm kiếm có giới hạn chưa tìm được ba tập điểm khác nhau thỏa ràng buộc; "
                "không nhân bản lịch. Có thể đổi sở thích, bỏ ghim hoặc tăng thời gian."
            )
        if response.incomplete_search:
            response.messages.append("Đã hết giới hạn tính toán; chỉ hiển thị phương án hoàn thành.")
        return response

    @staticmethod
    def _rank(place: TourismPlace, origin: TourismPlace, request: DayPlanRequest,
              strategy: Strategy) -> tuple[float, ...]:
        distance = haversine_distance_meters(origin.lat, origin.lng, place.lat, place.lng)
        matches = len(set(place.metadata.interests) & set(request.interests))
        price = place.metadata.price
        known = price is not None and fresh(price.verified_on, request.start_at)
        cost = price.maximum * (request.people if price.unit == "person" else 1) if known else 0
        if strategy == "saving":
            return (0 if known else 1, cost, -matches, distance, place.id)
        if strategy == "less_travel":
            return (distance, -matches, place.id)
        return (-matches, distance, place.id)

    @staticmethod
    def _order(places: list[TourismPlace], origin: TourismPlace,
               start_at: datetime) -> list[TourismPlace]:
        remaining = list(places)
        ordered: list[TourismPlace] = []
        current = origin
        while remaining:
            def closing(place: TourismPlace) -> int:
                windows = place.metadata.exceptions.get(start_at.date(), place.metadata.opening_hours)
                return min((w.closes for w in windows if w.weekday == start_at.weekday()),
                           default=1440)
            target = min(remaining, key=lambda p: (
                closing(p), haversine_distance_meters(current.lat, current.lng, p.lat, p.lng), p.id,
            ))
            ordered.append(target)
            remaining.remove(target)
            current = target
        return ordered

    @staticmethod
    def _stop(place: TourismPlace, prefix: str, **flags: bool) -> RoutableStop:
        return RoutableStop(id=f"{prefix}:{place.id}", label=place.name, lat=place.lat,
                            lng=place.lng, address=place.address, source="postgis_direct", **flags)
