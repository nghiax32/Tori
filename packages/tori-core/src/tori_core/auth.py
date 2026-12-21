"""Đăng nhập Google (OpenID Connect) và username/mật khẩu (xem accounts.py), dùng chung cho mọi app.

Danh tính người dùng được lưu trong cookie phiên (đã ký). Mỗi app tự quyết định có lưu
người dùng vào DB của nó hay không, thông qua callback `on_login`.
"""

from collections.abc import Callable
from dataclasses import asdict, dataclass

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from tori_core import accounts
from tori_core.config import get_settings

GOOGLE_METADATA_URL = "https://accounts.google.com/.well-known/openid-configuration"
SESSION_KEY = "identity"


@dataclass(frozen=True)
class Identity:
    sub: str
    email: str
    name: str | None = None
    picture: str | None = None


class DevLoginIn(BaseModel):
    email: str
    name: str | None = None


class PasswordLoginIn(BaseModel):
    username: str
    password: str


class SetPasswordIn(BaseModel):
    username: str
    password: str
    current_password: str | None = None  # bắt buộc với tài khoản tự đăng ký (không gắn Google)


PW_PREFIX = "pw:"


def identity_of(account: accounts.Account) -> Identity:
    """Tài khoản gắn Google: đúng danh tính Google đó. Tự đăng ký: danh tính riêng theo id tài khoản."""
    if account.google_sub:
        return Identity(sub=account.google_sub, email=account.email or "", name=account.name)
    return Identity(
        sub=f"{PW_PREFIX}{account.id}", email=f"u{account.id}@{accounts.FAKE_EMAIL_DOMAIN}", name=account.username
    )


def _account_of(identity: Identity) -> accounts.Account | None:
    if identity.sub.startswith(PW_PREFIX):
        return accounts.find(account_id=int(identity.sub.removeprefix(PW_PREFIX)))
    return accounts.find(google_sub=identity.sub)


def local_identity() -> Identity:
    """Người dùng duy nhất khi AUTH_DISABLED=true: cùng danh tính với "Đăng nhập dev" bằng LOCAL_USER_EMAIL."""
    email = get_settings().local_user_email.strip()
    return Identity(sub=f"dev:{email}", email=email, name=email.split("@")[0])


def get_identity(request: Request) -> Identity:
    """Dependency: trả về người đang đăng nhập, hoặc 401."""
    settings = get_settings()
    if settings.auth_disabled:
        return local_identity()
    data = request.session.get(SESSION_KEY)
    if not data:
        raise HTTPException(status_code=401, detail="Chưa đăng nhập")
    return Identity(**data)


def _safe_next(next_url: str) -> str:
    # Chỉ cho phép đường dẫn nội bộ, tránh open redirect.
    return next_url if next_url.startswith("/") and not next_url.startswith("//") else "/"


def build_auth_router(on_login: Callable[[Identity], None] | None = None) -> APIRouter:
    settings = get_settings()
    router = APIRouter(prefix="/api/auth", tags=["auth"])
    oauth = OAuth()
    if settings.google_enabled:
        oauth.register(
            name="google",
            client_id=settings.google_client_id,
            client_secret=settings.google_client_secret,
            server_metadata_url=GOOGLE_METADATA_URL,
            client_kwargs={"scope": "openid email profile"},
        )

    def sign_in(request: Request, identity: Identity) -> None:
        if on_login:
            on_login(identity)
        request.session[SESSION_KEY] = asdict(identity)

    @router.get("/config")
    def auth_config() -> dict:
        return {"google": settings.google_enabled, "dev": settings.is_dev, "password": True}

    @router.get("/login")
    async def login(request: Request, next: str = "/"):
        if not settings.google_enabled:
            raise HTTPException(status_code=404, detail="Chưa cấu hình Google OAuth")
        request.session["next"] = _safe_next(next)
        redirect_uri = str(request.url_for("auth_callback"))
        return await oauth.google.authorize_redirect(request, redirect_uri)

    @router.get("/callback", name="auth_callback")
    async def callback(request: Request):
        if not settings.google_enabled:
            raise HTTPException(status_code=404, detail="Chưa cấu hình Google OAuth")
        try:
            token = await oauth.google.authorize_access_token(request)
        except OAuthError:
            return RedirectResponse("/?login_error=1")
        info = token.get("userinfo") or {}
        if not info.get("sub") or not info.get("email_verified"):
            return RedirectResponse("/?login_error=1")
        sign_in(
            request,
            Identity(sub=info["sub"], email=info["email"], name=info.get("name"), picture=info.get("picture")),
        )
        return RedirectResponse(request.session.pop("next", "/"))

    @router.post("/dev-login")
    def dev_login(body: DevLoginIn, request: Request) -> dict:
        if not settings.is_dev:
            raise HTTPException(status_code=404)
        identity = Identity(sub=f"dev:{body.email}", email=body.email, name=body.name or body.email.split("@")[0])
        sign_in(request, identity)
        return asdict(identity)

    @router.post("/password-login")
    def password_login(body: PasswordLoginIn, request: Request) -> dict:
        key = body.username.strip().lower()
        if accounts.too_many_fails(key):
            raise HTTPException(status_code=429, detail="Sai quá nhiều lần. Bạn thử lại sau 15 phút nhé.")
        account = accounts.authenticate(body.username, body.password)
        if account is None:
            accounts.record_fail(key)
            raise HTTPException(status_code=401, detail="Sai tên đăng nhập hoặc mật khẩu")
        accounts.clear_fails(key)
        identity = identity_of(account)
        sign_in(request, identity)
        return asdict(identity)

    @router.post("/register")
    def register(body: PasswordLoginIn, request: Request) -> dict:
        try:
            account = accounts.register(body.username, body.password)
        except accounts.AccountError as e:
            raise HTTPException(status_code=400, detail=str(e)) from None
        identity = identity_of(account)
        sign_in(request, identity)
        return asdict(identity)

    @router.get("/account")
    def account(request: Request) -> dict:
        identity = get_identity(request)
        a = _account_of(identity)
        return {"username": a.username if a else None, "linked": not identity.sub.startswith(PW_PREFIX)}

    @router.post("/password")
    def set_password(body: SetPasswordIn, request: Request) -> dict:
        """Đặt/đổi username và mật khẩu cho người đang đăng nhập. Đăng nhập bằng Google thì đặt lại được
        không cần mật khẩu cũ (Google đã xác minh); tài khoản tự đăng ký phải nhập đúng mật khẩu hiện tại."""
        identity = get_identity(request)
        try:
            if identity.sub.startswith(PW_PREFIX):
                current = _account_of(identity)
                if current is None:
                    raise HTTPException(status_code=401, detail="Chưa đăng nhập")
                if not accounts.verify_password(body.current_password or "", current.password_hash):
                    raise HTTPException(status_code=400, detail="Mật khẩu hiện tại không đúng")
                a = accounts.save_password(username=body.username, password=body.password, account_id=current.id)
            else:
                a = accounts.save_password(
                    username=body.username,
                    password=body.password,
                    google_sub=identity.sub,
                    email=identity.email,
                    name=identity.name,
                )
        except accounts.AccountError as e:
            raise HTTPException(status_code=400, detail=str(e)) from None
        if identity.sub.startswith(PW_PREFIX):
            request.session[SESSION_KEY] = asdict(identity_of(a))  # tên hiển thị = username mới
        return {"username": a.username}

    @router.post("/logout")
    def logout(request: Request) -> dict:
        request.session.clear()
        return {"ok": True}

    @router.get("/me")
    def me(request: Request) -> dict:
        # local: đăng nhập đang tắt, trang ẩn nút Đăng xuất / Tài khoản
        return asdict(get_identity(request)) | ({"local": True} if get_settings().auth_disabled else {})

    return router
