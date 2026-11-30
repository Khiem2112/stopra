"""Day planning, separate user sessions, owner history and fixed public sharing."""

import asyncio
import base64
import json
import secrets
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.admin_logs import (
    _get_redis_client,
    _is_https_request,
    require_admin_session,
)
from app.api.v1.dependencies import get_client_ip
from app.clients.osrm_client import OSRMClient
from app.core.admin_auth import AdminSessionPayload
from app.core.database import get_db_session
from app.core.user_auth import (
    USER_COOKIE,
    hash_password,
    hash_token,
    require_same_origin,
    require_user,
    verify_password,
)
from app.repositories.account_repository import AccountRepository
from app.repositories.history_repository import HistoryRepository
from app.repositories.tourism_repository import TourismRepository
from app.schemas.tourism import (
    HCMC_TZ,
    AccountCredentials,
    ContentAction,
    ContentDraft,
    DayAlternative,
    DayPlanRequest,
    DayPlanResponse,
    ReplanRequest,
    SavedTripUpdate,
    SaveTripRequest,
    TourismMetadata,
)
from app.services.routing_service import RoutingService
from app.services.sharing_service import public_snapshot
from app.services.tourism_service import TourismService, content_is_usable

feature_router = APIRouter()
Session = Annotated[AsyncSession, Depends(get_db_session)]
User = Annotated[dict[str, Any], Depends(require_user)]
Admin = Annotated[AdminSessionPayload, Depends(require_admin_session)]
SameOrigin = Depends(require_same_origin)
ContentPlaceId = Annotated[int, Path(gt=0, le=9223372036854775807)]
_DUMMY_HASH = hash_password("dummy-password-only-for-timing")


def get_tourism_routing(request: Request) -> RoutingService:
    """Use the single lifespan OSRM client and its existing fallback policies."""
    client: OSRMClient = request.app.state.osrm_client
    return RoutingService(osrm_client=client)


Routing = Annotated[RoutingService, Depends(get_tourism_routing)]


def _not_found() -> HTTPException:
    return HTTPException(404, "Không tìm thấy chuyến hoặc link còn hiệu lực.")


def _private_record(record: dict[str, Any]) -> dict[str, Any]:
    fields = ("id", "name", "request_payload", "snapshot", "archived", "created_at", "updated_at")
    return {key: record[key] for key in fields}


async def _issue_session(user_id: UUID, email: str, session: AsyncSession,
                         request: Request, response: Response) -> dict[str, Any]:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(UTC) + timedelta(days=7)
    await AccountRepository(session).create_session(user_id, hash_token(token), expires)
    response.set_cookie(USER_COOKIE, token, max_age=7*86400, httponly=True, samesite="strict",
                        secure=_is_https_request(request), path="/api/v1")
    return {"email": email, "expires_at": expires}


@feature_router.post("/accounts/register", dependencies=[SameOrigin], status_code=201)
async def register(payload: AccountCredentials, session: Session,
                   request: Request, response: Response) -> dict[str, Any]:
    cache = await _get_redis_client(request)
    count = await cache.increment_with_expiry(
        f"ratelimit:v1:registration:{get_client_ip(request)}", 3600,
    ) if cache else None
    if count is None:
        raise HTTPException(503, "Chưa kiểm tra được giới hạn đăng ký. Vui lòng thử lại.")
    if count > 5:
        raise HTTPException(429, "Tối đa 5 lượt đăng ký mỗi giờ. Vui lòng thử lại sau.")
    encoded = await asyncio.to_thread(hash_password, payload.password)
    user_id = await AccountRepository(session).register(payload.email, encoded)
    if user_id is None:
        raise HTTPException(409, "Email đã được đăng ký. Hãy đăng nhập.")
    return await _issue_session(user_id, payload.email.casefold(), session, request, response)


@feature_router.post("/accounts/login", dependencies=[SameOrigin])
async def login(payload: AccountCredentials, session: Session,
                request: Request, response: Response) -> dict[str, Any]:
    record = await AccountRepository(session).credentials(payload.email)
    valid = await asyncio.to_thread(verify_password, payload.password,
                                    record["password_hash"] if record else _DUMMY_HASH)
    if record is None or not valid:
        raise HTTPException(401, "Email hoặc mật khẩu không đúng.")
    return await _issue_session(record["id"], record["email"], session, request, response)


@feature_router.get("/accounts/me")
async def me(user: User) -> dict[str, Any]:
    return {"email": user["email"], "expires_at": user["expires_at"]}


@feature_router.post("/accounts/logout", dependencies=[SameOrigin])
async def logout(session: Session, request: Request, response: Response) -> dict[str, str]:
    await AccountRepository(session).logout(hash_token(request.cookies.get(USER_COOKIE, "")))
    response.delete_cookie(USER_COOKIE, path="/api/v1")
    return {"status": "ok"}


@feature_router.get("/tourism/places")
async def tourism_places(session: Session, q: Annotated[str, Query(max_length=120)] = "") -> Any:
    places = await TourismRepository(session).search(q.strip())
    await session.commit()
    return {"places": places}


@feature_router.get("/admin/tourism/{place_id}")
async def content(place_id: ContentPlaceId, admin: Admin, session: Session) -> Any:
    result = await TourismRepository(session).content(place_id)
    if result is None:
        raise HTTPException(404, "Địa điểm chưa có metadata du lịch; tạo nháp với revision 0.")
    return result


@feature_router.put("/admin/tourism/{place_id}", dependencies=[SameOrigin])
async def draft(place_id: ContentPlaceId, payload: ContentDraft, admin: Admin, session: Session) -> Any:
    repository = TourismRepository(session)
    if not await repository.draft(place_id, payload.metadata, payload.expected_revision, admin.username):
        raise HTTPException(409, "Địa điểm không tồn tại hoặc revision đã thay đổi. Hãy tải lại.")
    return await repository.content(place_id)


@feature_router.post("/admin/tourism/{place_id}/publish", dependencies=[SameOrigin])
async def publish(place_id: ContentPlaceId, payload: ContentAction, admin: Admin, session: Session) -> Any:
    repository = TourismRepository(session)
    record = await repository.content(place_id)
    if record is None:
        raise HTTPException(404, "Chưa có bản nháp.")
    if record["revision"] != payload.expected_revision:
        raise HTTPException(409, "Bản nháp đã thay đổi. Hãy tải lại trước khi duyệt.")
    metadata = TourismMetadata.model_validate(record["draft"])
    if not content_is_usable(metadata, datetime.now(HCMC_TZ)):
        raise HTTPException(422, "Cần xác nhận TP.HCM, giờ mở cửa và nguồn không quá 90 ngày.")
    if metadata.price and metadata.price.verified_on > datetime.now(HCMC_TZ).date():
        raise HTTPException(422, "Ngày xác minh giá không thể nằm trong tương lai.")
    if not await repository.publish(place_id, payload.expected_revision, admin.username, False):
        raise HTTPException(409, "Bản nháp đã thay đổi. Hãy tải lại trước khi duyệt.")
    return await repository.content(place_id)


@feature_router.post("/admin/tourism/{place_id}/suspend", dependencies=[SameOrigin])
async def suspend(place_id: ContentPlaceId, payload: ContentAction, admin: Admin, session: Session) -> Any:
    repository = TourismRepository(session)
    if not await repository.publish(place_id, payload.expected_revision, admin.username, True):
        raise HTTPException(409, "Revision đã thay đổi hoặc nội dung không tồn tại.")
    return await repository.content(place_id)


async def _plan(payload: DayPlanRequest, session: AsyncSession,
                routing: RoutingService) -> DayPlanResponse:
    result = await TourismService(TourismRepository(session), routing).plan(payload)
    if result.alternatives:
        token = secrets.token_urlsafe(32)
        result.plan_id = await HistoryRepository(session).store_plan(
            payload, result.alternatives, hash_token(token),
        )
        result.plan_token = token
    return result


@feature_router.post("/tourism/plan", response_model=DayPlanResponse, dependencies=[SameOrigin])
async def plan(payload: DayPlanRequest, session: Session, routing: Routing) -> DayPlanResponse:
    return await _plan(payload, session, routing)


@feature_router.post("/history", dependencies=[SameOrigin], status_code=201)
async def save_trip(payload: SaveTripRequest, user: User, session: Session) -> Any:
    record = await HistoryRepository(session).save_plan(
        user["id"], payload.name, payload.plan_id, hash_token(payload.plan_token), payload.alternative_id,
    )
    if record is None:
        raise HTTPException(404, "Kết quả không tồn tại hoặc đã quá một giờ. Hãy lập lại trước khi lưu.")
    return _private_record(record)


@feature_router.get("/history")
async def history(
    user: User, session: Session, q: Annotated[str, Query(max_length=120)] = "",
    from_date: date | None = None, to_date: date | None = None, archived: bool = False,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> Any:
    cursor_at = cursor_id = None
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "Khoảng ngày không hợp lệ.")
    if cursor:
        try:
            data = json.loads(base64.urlsafe_b64decode(cursor.encode()))
            cursor_at = datetime.fromisoformat(data["at"])
            cursor_id = UUID(data["id"])
            if cursor_at.tzinfo is None:
                raise ValueError
        except (ValueError, KeyError, TypeError, UnicodeError):
            raise HTTPException(422, "Tham số phân trang không hợp lệ.") from None
    records = await HistoryRepository(session).list(
        user["id"], q.strip(), from_date, to_date, archived, cursor_at, cursor_id, limit,
    )
    next_cursor = None
    if len(records) > limit:
        last = records[limit-1]
        next_cursor = base64.urlsafe_b64encode(json.dumps({
            "at": last["created_at"].isoformat(), "id": str(last["id"]),
        }).encode()).decode()
    return {"items": records[:limit], "next_cursor": next_cursor}


@feature_router.get("/history/{trip_id}")
async def detail(trip_id: UUID, user: User, session: Session) -> Any:
    record = await HistoryRepository(session).get(user["id"], trip_id)
    if record is None:
        raise _not_found()
    return _private_record(record)


@feature_router.patch("/history/{trip_id}", dependencies=[SameOrigin])
async def update(trip_id: UUID, payload: SavedTripUpdate, user: User, session: Session) -> Any:
    record = await HistoryRepository(session).update(user["id"], trip_id, payload.name, payload.archived)
    if record is None:
        raise _not_found()
    return _private_record(record)


@feature_router.post("/history/{trip_id}/replan", dependencies=[SameOrigin])
async def replan(trip_id: UUID, payload: ReplanRequest, user: User,
                 session: Session, routing: Routing) -> DayPlanResponse:
    record = await HistoryRepository(session).get(user["id"], trip_id)
    if record is None:
        raise _not_found()
    values = dict(record["request_payload"])
    values["start_at"] = payload.start_at
    values["required_place_ids"] = [v["place"]["id"] for v in record["snapshot"]["visits"]]
    request = DayPlanRequest.model_validate(values)
    await session.commit()
    result = await _plan(request, session, routing)
    result.messages.insert(0, "Đã lập lại theo thông tin mới nhất; kế hoạch cũ vẫn được giữ nguyên.")
    return result


@feature_router.get("/history/{trip_id}/share-preview")
async def preview(trip_id: UUID, user: User, session: Session) -> Any:
    record = await HistoryRepository(session).get(user["id"], trip_id)
    if record is None or record["archived"]:
        raise _not_found()
    return public_snapshot(DayAlternative.model_validate(record["snapshot"]))


@feature_router.post("/history/{trip_id}/shares", dependencies=[SameOrigin], status_code=201)
async def create_share(trip_id: UUID, user: User, session: Session) -> Any:
    repository = HistoryRepository(session)
    record = await repository.get(user["id"], trip_id, lock=True)
    if record is None or record["archived"]:
        raise _not_found()
    snapshot = public_snapshot(DayAlternative.model_validate(record["snapshot"]))
    if len(snapshot["visits"]) < 2:
        raise HTTPException(422, "Cần ít nhất 2 địa điểm công khai để chia sẻ.")
    token = secrets.token_urlsafe(32)
    share = await repository.create_share(user["id"], trip_id, hash_token(token), snapshot)
    if share is None:
        raise _not_found()
    return {**share, "path": f"/shared/{token}"}


@feature_router.get("/history/{trip_id}/shares")
async def shares(trip_id: UUID, user: User, session: Session) -> Any:
    records = await HistoryRepository(session).shares(user["id"], trip_id)
    if records is None:
        raise _not_found()
    return {"items": records}


@feature_router.delete("/history/{trip_id}/shares/{share_id}", dependencies=[SameOrigin])
async def revoke(trip_id: UUID, share_id: UUID, user: User, session: Session) -> Any:
    if not await HistoryRepository(session).revoke(user["id"], trip_id, share_id):
        raise _not_found()
    return {"status": "revoked"}


@feature_router.get("/shared/{token}")
async def shared(token: str, session: Session, response: Response) -> Any:
    if not 32 <= len(token) <= 128:
        raise _not_found()
    record = await HistoryRepository(session).public(hash_token(token))
    if record is None:
        raise _not_found()
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return record
