from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_SECRET = "dev-insecure-secret-change-me"


class Settings(BaseSettings):
    """Cấu hình đọc từ biến môi trường (hoặc file .env ở thư mục đang chạy)."""

    # env_ignore_empty: dòng "PUBLIC_PORT=" (rỗng) trong .env = dùng giá trị mặc định
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", env_ignore_empty=True)

    tori_env: str = "dev"  # dev | prod
    tori_domain: str = "localhost"
    tori_scheme: str = "http"
    public_port: int | None = None

    secret_key: str = DEV_SECRET
    google_client_id: str = ""
    google_client_secret: str = ""
    # Chạy một mình trên máy (chỉ TORI_ENV=dev): bỏ đăng nhập, mọi request là người dùng LOCAL_USER_EMAIL.
    # Danh tính giống "Đăng nhập dev" bằng email đó, nên dữ liệu đã tạo khi đăng nhập dev vẫn dùng được.
    auth_disabled: bool = False
    local_user_email: str = ""

    data_dir: Path = Path("data")
    # Postgres (VD Neon): postgresql://... , mỗi app một schema. Trống hoặc "sqlite": SQLite trong DATA_DIR
    database_url: str = ""
    # Tài khoản username/mật khẩu khi dùng SQLite: AUTH_DIR/auth.db (trống = DATA_DIR). Docker đặt một
    # volume dùng chung cho mọi app, để đăng ký ở app này thì đăng nhập được ở app khác
    auth_dir: Path | None = None
    static_dir: Path | None = None
    timezone: str = "Asia/Ho_Chi_Minh"

    @property
    def is_dev(self) -> bool:
        return self.tori_env == "dev"

    @property
    def google_enabled(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret)

    @property
    def cookie_domain(self) -> str | None:
        """Domain của cookie đăng nhập: domain gốc để hub và mọi subdomain dùng chung một phiên.
        localhost: trình duyệt không chia cookie sang *.localhost, nên để mặc định (chỉ host đó)."""
        return None if self.tori_domain == "localhost" else self.tori_domain

    def app_url(self, subdomain: str = "") -> str:
        """URL công khai của một app; subdomain rỗng = trang hub."""
        host = f"{subdomain}.{self.tori_domain}" if subdomain else self.tori_domain
        port = f":{self.public_port}" if self.public_port else ""
        return f"{self.tori_scheme}://{host}{port}"


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if not settings.is_dev and settings.secret_key == DEV_SECRET:
        raise RuntimeError("TORI_ENV=prod nhưng SECRET_KEY vẫn là giá trị mặc định. Hãy đặt SECRET_KEY.")
    if settings.auth_disabled and not settings.is_dev:
        raise RuntimeError("AUTH_DISABLED=true chỉ dùng được khi TORI_ENV=dev (máy cá nhân).")
    if settings.auth_disabled and "@" not in settings.local_user_email:
        raise RuntimeError("AUTH_DISABLED=true cần LOCAL_USER_EMAIL: email của người dùng trên máy này.")
    return settings
