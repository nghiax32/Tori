from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import Select, case, func, select
from sqlalchemy.orm import Session
from tori_core import Identity, get_identity, get_settings

from news import sync
from news.config import get_news_settings
from news.db import get_session
from news.models import Bulletin, SyncState
from news.parser import normalize
from news.render import to_html
from news.structure import refang, structure

router = APIRouter(prefix="/api", tags=["news"])
SessionDep = Annotated[Session, Depends(get_session)]


def owner(request: Request) -> Identity:
    """Chỉ chủ hộp thư (NEWS_OWNER_EMAILS) được xem: bản tin lấy từ Gmail riêng."""
    identity = get_identity(request)
    owners = get_news_settings().owner_emails
    if owners and identity.email.lower() in owners:
        return identity
    if not owners and get_settings().is_dev:
        return identity
    raise HTTPException(status_code=403, detail="Bạn không có quyền xem bản tin này.")


OwnerDep = Annotated[Identity, Depends(owner)]


class BulletinSummary(BaseModel):
    id: int
    edition: str
    bulletin_date: date
    title: str


class BulletinOut(BulletinSummary):
    html: str
    structure: dict[str, Any] | None  # các mục và các tin đã tách; None: trang hiện `html` như cũ
    received_at: datetime


class StatusOut(BaseModel):
    configured: bool
    last_run_at: datetime | None
    last_ok: bool | None
    last_error: str | None
    last_added: int
    next_run_at: datetime | None


def _utc(dt: datetime | None) -> datetime | None:
    return dt.replace(tzinfo=UTC) if dt is not None and dt.tzinfo is None else dt


class MonthCount(BaseModel):
    month: str  # "2026-12"
    count: int


def _visible(q: str) -> Select[tuple[Bulletin]]:
    """Bản tin được liệt kê: bỏ bản tối cũ (đã bỏ, vẫn nằm trong DB); có `q` thì phải chứa mọi từ (không dấu)."""
    stmt = select(Bulletin).where(Bulletin.edition != "evening")
    for word in normalize(q).split():
        stmt = stmt.where(Bulletin.search_text.contains(word, autoescape=True))
    return stmt


@router.get("/bulletins/months")
def list_months(_: OwnerDep, session: SessionDep, q: str = "") -> list[MonthCount]:
    """Các tháng có bản tin (khớp `q`) và số bản tin mỗi tháng, mới nhất trước."""
    stmt = (
        _visible(q)
        .with_only_columns(Bulletin.bulletin_date, func.count())
        .group_by(Bulletin.bulletin_date)
    )
    counts: dict[str, int] = {}
    for day, n in session.execute(stmt):
        key = day.strftime("%Y-%m")
        counts[key] = counts.get(key, 0) + n
    return [MonthCount(month=m, count=n) for m, n in sorted(counts.items(), reverse=True)]


@router.get("/bulletins")
def list_bulletins(
    _: OwnerDep,
    session: SessionDep,
    q: str = "",
    month: Annotated[str | None, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")] = None,
    limit: int = 200,
) -> list[BulletinSummary]:
    """Mới nhất trước; trong một ngày: tổng hợp tuần, bản công nghệ, rồi bản thời sự.
    `month` ("2026-12"): chỉ bản tin của tháng đó."""
    stmt = _visible(q).order_by(
        Bulletin.bulletin_date.desc(),
        case(
            (Bulletin.edition == "weekly", 0),
            (Bulletin.edition == "tech", 1),
            else_=2,
        ),
    )
    if month:
        y, m = map(int, month.split("-"))
        start = date(y, m, 1)
        end = date(y + m // 12, m % 12 + 1, 1)
        stmt = stmt.where(Bulletin.bulletin_date >= start, Bulletin.bulletin_date < end)
    return [BulletinSummary.model_validate(b, from_attributes=True) for b in session.scalars(stmt.limit(min(limit, 500)))]


@router.get("/bulletins/{bulletin_id}")
def get_bulletin(bulletin_id: int, _: OwnerDep, session: SessionDep) -> BulletinOut:
    b = session.get(Bulletin, bulletin_id)
    if b is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy bản tin.")
    return BulletinOut(
        id=b.id,
        edition=b.edition,
        bulletin_date=b.bulletin_date,
        title=b.title,
        html=to_html(refang(b.body_md)),
        structure=structure(b.body_md),
        received_at=_utc(b.received_at),
    )


def _status(session: Session) -> StatusOut:
    from zoneinfo import ZoneInfo

    settings = get_news_settings()
    state = session.get(SyncState, 1)
    times = settings.fetch_times
    now = datetime.now(ZoneInfo(get_settings().timezone))
    return StatusOut(
        configured=settings.gmail_configured,
        last_run_at=_utc(state.last_run_at) if state else None,
        last_ok=state.last_ok if state else None,
        last_error=state.last_error if state else None,
        last_added=state.last_added if state else 0,
        next_run_at=sync.next_run(now, times) if settings.gmail_configured and times else None,
    )


@router.get("/status")
def status(_: OwnerDep, session: SessionDep) -> StatusOut:
    return _status(session)


@router.post("/sync")
def sync_now(_: OwnerDep, session: SessionDep) -> StatusOut:
    """Quét Gmail ngay (nút "Quét ngay"), không chờ tới giờ quét."""
    sync.run_sync()
    session.expire_all()
    return _status(session)
