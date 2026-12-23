import pytest
from fastapi.testclient import TestClient

from tori_core import accounts, build_auth_router, create_app, get_settings


@pytest.fixture
def client(tmp_path, monkeypatch):
    # SQLite tạm: không dùng DATABASE_URL (Postgres) trong .env
    monkeypatch.setenv("DATABASE_URL", "sqlite")
    monkeypatch.setenv("AUTH_DIR", str(tmp_path))
    monkeypatch.setenv("TORI_ENV", "dev")
    monkeypatch.setenv("AUTH_DISABLED", "false")
    monkeypatch.setenv("TORI_DOMAIN", "localhost")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "x")  # bất kỳ, khác rỗng, để .env không thắng
    get_settings.cache_clear()
    accounts.engine.cache_clear()
    accounts._fails.clear()
    app = create_app("test")
    app.include_router(build_auth_router())
    with TestClient(app) as c:
        yield c
    get_settings.cache_clear()
    accounts.engine.cache_clear()


def test_password_hash_roundtrip():
    h = accounts.hash_password("mật khẩu dài")
    assert h.startswith("scrypt$") and "mật khẩu" not in h
    assert accounts.verify_password("mật khẩu dài", h)
    assert not accounts.verify_password("sai", h)
    assert not accounts.verify_password("x", "hỏng")


def test_register_login_logout(client, tmp_path):
    r = client.post("/api/auth/register", json={"username": " Minh.Anh ", "password": "12345678"})
    assert r.status_code == 200
    assert (tmp_path / "auth.db").exists()  # SQLite nằm ở AUTH_DIR
    me = client.get("/api/auth/me").json()
    assert me["sub"].startswith("pw:") and me["email"].endswith("@tori.invalid") and me["name"] == "minh.anh"
    assert client.get("/api/auth/account").json() == {"username": "minh.anh", "linked": False}

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401
    assert client.post("/api/auth/password-login", json={"username": "minh.anh", "password": "sai-mat-khau"}).status_code == 401
    r = client.post("/api/auth/password-login", json={"username": "MINH.ANH", "password": "12345678"})
    assert r.status_code == 200 and r.json() == me  # cùng danh tính, cùng dữ liệu


@pytest.mark.parametrize(
    "username,password",
    [("ab", "12345678"), ("có dấu", "12345678"), ("-abc", "12345678"), ("abc", "1234567"), ("abc", "x" * 129)],
)
def test_register_rejects_bad_input(client, username, password):
    r = client.post("/api/auth/register", json={"username": username, "password": password})
    assert r.status_code == 400


def test_register_duplicate(client):
    assert client.post("/api/auth/register", json={"username": "lan", "password": "12345678"}).status_code == 200
    r = client.post("/api/auth/register", json={"username": "LAN", "password": "87654321"})
    assert r.status_code == 400 and "đã có người dùng" in r.json()["detail"]


def test_too_many_fails(client):
    client.post("/api/auth/register", json={"username": "hoa", "password": "12345678"})
    for _ in range(accounts.MAX_FAILS):
        assert client.post("/api/auth/password-login", json={"username": "hoa", "password": "sai"}).status_code == 401
    # đúng mật khẩu cũng bị chặn tạm thời
    assert client.post("/api/auth/password-login", json={"username": "hoa", "password": "12345678"}).status_code == 429


def test_self_registered_change_password_needs_current(client):
    client.post("/api/auth/register", json={"username": "binh", "password": "12345678"})
    sub = client.get("/api/auth/me").json()["sub"]
    body = {"username": "binh2", "password": "newpassword"}
    assert client.post("/api/auth/password", json=body).status_code == 400
    assert client.post("/api/auth/password", json={**body, "current_password": "sai"}).status_code == 400
    r = client.post("/api/auth/password", json={**body, "current_password": "12345678"})
    assert r.json() == {"username": "binh2"}
    me = client.get("/api/auth/me").json()
    assert (me["sub"], me["name"]) == (sub, "binh2")  # đổi username: vẫn danh tính cũ
    client.post("/api/auth/logout")
    assert client.post("/api/auth/password-login", json={"username": "binh", "password": "12345678"}).status_code == 401
    r = client.post("/api/auth/password-login", json={"username": "binh2", "password": "newpassword"})
    assert r.json()["sub"] == sub


def test_link_to_logged_in_identity(client):
    # đăng nhập dev giống như đăng nhập Google: email do nhà cung cấp xác nhận
    client.post("/api/auth/dev-login", json={"email": "giang@example.com", "name": "Giang"})
    google = client.get("/api/auth/me").json()
    assert client.get("/api/auth/account").json() == {"username": None, "linked": True}
    r = client.post("/api/auth/password", json={"username": "giang", "password": "12345678"})
    assert r.json() == {"username": "giang"}
    # quên mật khẩu: đang đăng nhập bằng danh tính gắn kèm thì đặt lại không cần mật khẩu cũ
    assert client.post("/api/auth/password", json={"username": "giang", "password": "abcdefgh"}).status_code == 200

    client.post("/api/auth/logout")
    r = client.post("/api/auth/password-login", json={"username": "giang", "password": "abcdefgh"})
    me = r.json()
    assert (me["sub"], me["email"], me["name"]) == (google["sub"], "giang@example.com", "Giang")

    # tên đã có người dùng thì người khác không lấy được
    client.post("/api/auth/dev-login", json={"email": "khac@example.com"})
    assert client.post("/api/auth/password", json={"username": "giang", "password": "12345678"}).status_code == 400


def test_password_endpoints_need_login(client):
    assert client.get("/api/auth/account").status_code == 401
    assert client.post("/api/auth/password", json={"username": "abc", "password": "12345678"}).status_code == 401
    assert client.get("/api/auth/config").json()["password"] is True


def test_auth_disabled_uses_local_user(client, monkeypatch):
    monkeypatch.setenv("AUTH_DISABLED", "true")
    monkeypatch.setenv("LOCAL_USER_EMAIL", "minh@example.com")
    get_settings.cache_clear()
    me = client.get("/api/auth/me").json()  # không cần đăng nhập
    # cùng danh tính với "Đăng nhập dev" bằng email đó: dữ liệu cũ vẫn thấy
    assert me == {"sub": "dev:minh@example.com", "email": "minh@example.com", "name": "minh", "picture": None, "local": True}


@pytest.mark.parametrize("env,email", [("prod", "minh@example.com"), ("dev", "")])
def test_auth_disabled_needs_dev_and_email(monkeypatch, tmp_path, env, email):
    monkeypatch.chdir(tmp_path)  # không đọc .env của máy: LOCAL_USER_EMAIL rỗng sẽ lấy giá trị trong đó
    monkeypatch.setenv("AUTH_DISABLED", "true")
    monkeypatch.setenv("TORI_ENV", env)
    monkeypatch.setenv("SECRET_KEY", "khoa-rieng-cho-test")
    monkeypatch.setenv("LOCAL_USER_EMAIL", email)
    get_settings.cache_clear()
    with pytest.raises(RuntimeError, match="AUTH_DISABLED"):
        get_settings()
    get_settings.cache_clear()
