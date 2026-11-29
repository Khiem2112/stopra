"""Whitelist the fixed public snapshot; never serialize a private plan wholesale."""

from typing import Any

from app.schemas.tourism import DayAlternative


def public_snapshot(alternative: DayAlternative) -> dict[str, Any]:
    visits = []
    for visit in alternative.visits:
        place = visit.place
        visits.append({
            "place": {"id": place.id, "name": place.name, "lat": place.lat, "lng": place.lng,
                      "address": place.address, "data_source": place.data_source,
                      "provenance": place.provenance},
            "starts_at": visit.starts_at.isoformat(), "ends_at": visit.ends_at.isoformat(),
            "price": visit.price.model_dump(mode="json") if visit.price else None,
            "group_minimum_vnd": visit.group_minimum_vnd,
            "group_maximum_vnd": visit.group_maximum_vnd,
        })
    return {
        "schema_version": 1, "visits": visits, "cost": alternative.cost.model_dump(mode="json"),
        "estimated_schedule": alternative.estimated_schedule, "travel_mode": "driving",
        "notice": "Lịch trình được chia sẻ cố định; điểm xuất phát và điểm cuối riêng tư đã được ẩn. "
                  "Google Maps sẽ tự tính lại đường đi và thời gian.",
    }
