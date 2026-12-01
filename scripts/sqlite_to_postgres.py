"""Chép dữ liệu một app từ file SQLite sang Postgres trong DATABASE_URL (schema = tên app).

    uv run scripts/sqlite_to_postgres.py calendar ./calendar.db

Lấy file SQLite đang chạy trong Docker: dừng app rồi chép cả thư mục /data (kèm file -wal):
    docker compose stop calendar && docker compose cp calendar:/data ./calendar-data

Chỉ chép vào bảng còn trống (chạy lại không bị nhân đôi dữ liệu). In số dòng, không in nội dung.
"""

import argparse
import importlib
from pathlib import Path

from sqlalchemy import create_engine, func, select, text

MODULES = {"calendar": "calendar_app", "note": "note", "news": "news", "learningenglish": "learningenglish"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("app", choices=sorted(MODULES))
    parser.add_argument("sqlite_file", type=Path)
    args = parser.parse_args()
    if not args.sqlite_file.is_file():
        parser.error(f"không thấy file {args.sqlite_file}")

    db = importlib.import_module(f"{MODULES[args.app]}.db")
    target = db.engine
    if target.dialect.name != "postgresql":
        raise SystemExit("DATABASE_URL chưa trỏ tới Postgres (xem .env)")
    source = create_engine(f"sqlite:///{args.sqlite_file.resolve()}?mode=ro", connect_args={"uri": True})

    db.Base.metadata.create_all(target)
    with source.connect() as src, target.begin() as dst:
        for table in db.Base.metadata.sorted_tables:  # bảng cha trước bảng con (khoá ngoại)
            if dst.scalar(select(func.count()).select_from(table)):
                print(f"{table.name}: đã có dữ liệu, bỏ qua")
                continue
            rows = [dict(r._mapping) for r in src.execute(select(table))]
            if rows:
                dst.execute(table.insert(), rows)
            # id chép nguyên từ SQLite: đẩy sequence lên để bản ghi mới không trùng id
            for col in table.primary_key.columns:
                if col.autoincrement is True or (col.autoincrement == "auto" and len(table.primary_key.columns) == 1):
                    if col.type.python_type is int:
                        dst.execute(
                            text(f"SELECT setval(pg_get_serial_sequence(:t, :c), COALESCE(MAX({col.name}), 0) + 1, false) FROM {table.name}"),
                            {"t": table.name, "c": col.name},
                        )
            print(f"{table.name}: {len(rows)} dòng")


if __name__ == "__main__":
    main()
