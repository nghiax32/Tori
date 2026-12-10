"""Tài khoản username/mật khẩu, dùng chung cho mọi app.

Hai loại tài khoản:
- tự đăng ký: chỉ có username, danh tính riêng (email giả `u<id>@tori.invalid`, không trùng email thật nào,
  và không đổi khi đổi username);
- gắn với Google: tạo khi đang đăng nhập Google, đăng nhập bằng mật khẩu sẽ ra đúng danh tính Google đó
  (cùng email, cùng dữ liệu). Email lấy từ Google nên đã được xác minh, người khác không tự khai được.

Postgres (DATABASE_URL): schema `auth`. SQLite: AUTH_DIR/auth.db (mặc định DATA_DIR), Docker đặt AUTH_DIR là
volume dùng chung để mọi app thấy cùng tài khoản.
"""

import base64
import hashlib
import hmac
import re
import secrets
import threading
import time
from datetime import UTC, datetime
from functools import cache

from sqlalchemy import Engine, String, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from tori_core.config import get_settings
from tori_core.db import make_engine

USERNAME_RE = re.compile(r"[a-z0-9][a-z0-9._-]{2,31}")
PASSWORD_MIN, PASSWORD_MAX = 8, 128
FAKE_EMAIL_DOMAIN = "tori.invalid"  # .invalid: tên miền dành riêng, không thể là email thật

# scrypt: N=2^14, r=8, p=1 (~16 MB RAM, vài chục ms mỗi lần băm)
_N, _R, _P = 2**14, 8, 1


class Base(DeclarativeBase):
    pass


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(32), unique=True)
    password_hash: Mapped[str]
    # Có khi gắn với Google: đăng nhập bằng mật khẩu sẽ ra danh tính Google này
    google_sub: Mapped[str | None] = mapped_column(unique=True)
    email: Mapped[str | None]
    name: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC).replace(tzinfo=None))


class AccountError(ValueError):
    """Lỗi do người dùng nhập (username sai dạng, đã có người dùng...)."""


@cache
def engine() -> Engine:
    settings = get_settings()
    e = make_engine("auth", directory=settings.auth_dir)
    Base.metadata.create_all(e)
    return e


def session() -> Session:
    return Session(engine(), expire_on_commit=False)


# ---------- mật khẩu ----------


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return f"scrypt${_N}${_R}${_P}${b64(salt)}${b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        expected = base64.b64decode(digest)
        got = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p))
    except ValueError:
        return False
    return hmac.compare_digest(got, expected)


# Băm sẵn một mật khẩu bất kỳ: username không tồn tại vẫn tốn cùng thời gian kiểm tra như khi có,
# để không đoán được username nào đã có qua thời gian phản hồi
_DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def normalize_username(username: str) -> str:
    u = username.strip().lower()
    if not USERNAME_RE.fullmatch(u):
        raise AccountError("Tên đăng nhập 3–32 ký tự, chỉ gồm chữ thường không dấu, số và . _ -")
    return u


def check_password_rules(password: str) -> None:
    if not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        raise AccountError(f"Mật khẩu cần từ {PASSWORD_MIN} đến {PASSWORD_MAX} ký tự")


# ---------- giới hạn số lần sai ----------

MAX_FAILS = 5
FAIL_WINDOW_S = 15 * 60
_fails: dict[str, list[float]] = {}
_fails_lock = threading.Lock()


def too_many_fails(username: str) -> bool:
    now = time.monotonic()
    with _fails_lock:
        recent = [t for t in _fails.get(username, []) if now - t < FAIL_WINDOW_S]
        if recent:
            _fails[username] = recent
        else:
            _fails.pop(username, None)
        return len(recent) >= MAX_FAILS


def record_fail(username: str) -> None:
    with _fails_lock:
        _fails.setdefault(username, []).append(time.monotonic())


def clear_fails(username: str) -> None:
    with _fails_lock:
        _fails.pop(username, None)


# ---------- thao tác ----------


def authenticate(username: str, password: str) -> Account | None:
    try:
        u = normalize_username(username)
    except AccountError:
        u = ""
    with session() as s:
        account = s.scalar(select(Account).where(Account.username == u)) if u else None
    if account is None:
        verify_password(password, _DUMMY_HASH)
        return None
    return account if verify_password(password, account.password_hash) else None


def register(username: str, password: str) -> Account:
    u = normalize_username(username)
    check_password_rules(password)
    with session() as s:
        account = Account(username=u, password_hash=hash_password(password))
        s.add(account)
        try:
            s.commit()
        except IntegrityError:
            raise AccountError("Tên đăng nhập này đã có người dùng") from None
        return account


def find(*, account_id: int | None = None, google_sub: str | None = None) -> Account | None:
    with session() as s:
        if account_id is not None:
            return s.get(Account, account_id)
        return s.scalar(select(Account).where(Account.google_sub == google_sub))


def save_password(
    *,
    username: str,
    password: str,
    account_id: int | None = None,
    google_sub: str | None = None,
    email: str | None = None,
    name: str | None = None,
) -> Account:
    """Đặt (hoặc đổi) username và mật khẩu: của tài khoản `account_id`, hoặc của tài khoản gắn với
    Google `google_sub` (chưa có thì tạo)."""
    u = normalize_username(username)
    check_password_rules(password)
    with session() as s:
        if account_id is not None:
            account = s.get(Account, account_id)
            if account is None:
                raise AccountError("Không tìm thấy tài khoản")
        else:
            account = s.scalar(select(Account).where(Account.google_sub == google_sub))
            if account is None:
                account = Account(google_sub=google_sub)
                s.add(account)
            account.email = email
            account.name = name
        account.username = u
        account.password_hash = hash_password(password)
        try:
            s.commit()
        except IntegrityError:
            raise AccountError("Tên đăng nhập này đã có người dùng") from None
        return account
