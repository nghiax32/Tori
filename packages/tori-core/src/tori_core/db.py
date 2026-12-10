from pathlib import Path

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import make_url

from tori_core.config import get_settings


def make_engine(name: str, directory: Path | None = None) -> Engine:
    """DATABASE_URL là Postgres: dùng schema `name` trong database đó (tự tạo nếu chưa có).
    Còn lại: SQLite tại <directory hoặc DATA_DIR>/<name>.db, bật foreign key và WAL."""
    settings = get_settings()
    url = settings.database_url
    if url.startswith(("postgres://", "postgresql://", "postgresql+")):
        return _postgres_engine(url, name)
    if url not in ("", "sqlite"):
        raise ValueError('DATABASE_URL phải là postgresql://..., hoặc để trống / "sqlite" để dùng SQLite')
    data_dir = directory or settings.data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{data_dir / f'{name}.db'}", connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.close()

    return engine


def _postgres_engine(url: str, schema: str) -> Engine:
    # timezone=UTC: cột DateTime(timezone=True) trả về giờ UTC như khi dùng SQLite
    engine = create_engine(
        make_url(url).set(drivername="postgresql+psycopg"),
        # Neon tự tắt sau 5 phút không dùng, làm đứt kết nối: bỏ kết nối đã mở quá 4 phút thay vì
        # kiểm tra (ping) mỗi lần lấy kết nối, vì mỗi lần ping tốn một lượt đi về database
        pool_recycle=240,
        connect_args={"options": f"-c search_path={schema} -c timezone=UTC"},
    )

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn, _record):
        autocommit = dbapi_conn.autocommit
        dbapi_conn.autocommit = True
        dbapi_conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{schema}"')
        dbapi_conn.autocommit = autocommit

    return engine
