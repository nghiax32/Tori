import { api, type AuthConfig } from "./api";
import { createDialog } from "./dialog";
import { h } from "./dom";

const RULES = "Tên đăng nhập 3–32 ký tự: chữ thường không dấu, số, dấu . _ -. Mật khẩu ít nhất 8 ký tự.";

const input = (attrs: Record<string, unknown>) =>
  h("input", { autocapitalize: "none", spellcheck: "false", required: true, ...attrs }) as HTMLInputElement;

/** Các ô Đăng nhập / Đăng ký bằng username + mật khẩu; `submit` gắn vào sự kiện submit của form chứa chúng. */
function passwordParts(onDone: () => void): { nodes: Node[]; submit: (e: Event) => Promise<void> } {
  let mode: "login" | "register" = "login";
  const username = input({ type: "text", name: "username", autocomplete: "username", maxlength: 32 });
  const password = input({ type: "password", name: "password", autocomplete: "current-password", maxlength: 128 });
  const hint = h("small", { class: "muted tori-login__hint" });
  const error = h("p", { class: "error-text", role: "alert" });
  const submitBtn = h("button", { class: "btn btn-primary", type: "submit" }, "Đăng nhập");
  const toggle = h("button", { class: "btn btn-ghost btn-sm", type: "button" });

  const setMode = (m: typeof mode) => {
    mode = m;
    submitBtn.textContent = m === "login" ? "Đăng nhập" : "Tạo tài khoản";
    password.autocomplete = m === "login" ? "current-password" : "new-password";
    hint.textContent = m === "register" ? RULES : "";
    toggle.textContent = m === "login" ? "Chưa có tài khoản? Đăng ký" : "Đã có tài khoản? Đăng nhập";
    error.textContent = "";
  };
  toggle.addEventListener("click", () => setMode(mode === "login" ? "register" : "login"));
  setMode("login");

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!username.value.trim() || !password.value) {
      error.textContent = "Nhập tên đăng nhập và mật khẩu.";
      return;
    }
    submitBtn.disabled = true;
    try {
      const url = mode === "login" ? "/api/auth/password-login" : "/api/auth/register";
      await api.post(url, { username: username.value, password: password.value });
      onDone();
    } catch (err) {
      error.textContent = (err as Error).message;
      submitBtn.disabled = false;
    }
  };

  return {
    nodes: [
      h("label", { class: "field" }, h("span", {}, "Tên đăng nhập"), username),
      h("label", { class: "field" }, h("span", {}, "Mật khẩu"), password),
      hint,
      error,
      h("div", { class: "tori-login__actions" }, submitBtn, toggle),
    ],
    submit,
  };
}

/** Form đăng nhập / đăng ký bằng username + mật khẩu, đặt trong trang đăng nhập của app. */
export function createPasswordLogin(onDone: () => void): HTMLFormElement {
  const { nodes, submit } = passwordParts(onDone);
  return h("form", { class: "tori-login", novalidate: true, onsubmit: submit }, ...nodes) as HTMLFormElement;
}

/** Hộp thoại đăng nhập (cho trang không có màn hình đăng nhập riêng, như hub và Bản tin). */
export function openLoginDialog(cfg: AuthConfig, next = "/"): void {
  const done = () => location.reload();
  const { nodes, submit } = passwordParts(done);
  const devEmail = input({ type: "email", value: "dev@example.com" });
  const { form, close } = createDialog(
    "Đăng nhập",
    [
      cfg.google
        ? h(
            "a",
            { class: "btn btn-primary", href: `/api/auth/login?next=${encodeURIComponent(next)}` },
            "Đăng nhập với Google",
          )
        : null,
      cfg.google ? h("p", { class: "muted tori-login__or" }, "hoặc") : null,
      ...nodes,
      cfg.dev
        ? h(
            "div",
            { class: "tori-login__dev" },
            h("label", { class: "field" }, h("span", {}, "Chế độ dev: đăng nhập không cần mật khẩu"), devEmail),
            h(
              "button",
              {
                class: "btn",
                type: "button",
                onclick: async () => {
                  await api.post("/api/auth/dev-login", { email: devEmail.value.trim() });
                  done();
                },
              },
              "Đăng nhập dev",
            ),
          )
        : null,
    ].filter((n): n is HTMLElement => n !== null),
    [h("button", { class: "btn btn-ghost", type: "button", onclick: () => close() }, "Đóng")],
  );
  form.addEventListener("submit", submit);
}

interface AccountInfo {
  username: string | null;
  linked: boolean; // gắn với Google (hoặc đăng nhập dev): đặt lại mật khẩu không cần mật khẩu cũ
}

// Đang mở hộp thoại Tài khoản: bấm thêm không mở cái thứ hai
let accountOpen = false;

/** Hộp thoại đặt / đổi tên đăng nhập và mật khẩu của người đang đăng nhập. */
export async function openAccountDialog(): Promise<void> {
  if (accountOpen) return;
  accountOpen = true;
  // mở hộp thoại ngay, điền thông tin khi server trả về (lần đầu có thể mất cả giây)
  const loading = h("p", { class: "muted", role: "status" }, "Đang tải…");
  const saveBtn = h("button", { class: "btn btn-primary", type: "submit", disabled: true }, "Lưu");
  const { dialog, form, close } = createDialog(
    "Tài khoản",
    [loading],
    [h("button", { class: "btn btn-ghost", type: "button", onclick: () => close() }, "Đóng"), saveBtn],
  );
  dialog.addEventListener("close", () => (accountOpen = false));
  let info: AccountInfo;
  try {
    info = await api.get<AccountInfo>("/api/auth/account");
  } catch (err) {
    loading.className = "error-text";
    loading.setAttribute("role", "alert");
    loading.textContent = `Không tải được thông tin tài khoản: ${(err as Error).message}`;
    return;
  }
  if (!dialog.open) return;
  const needCurrent = !info.linked;
  const username = input({ type: "text", autocomplete: "username", maxlength: 32, value: info.username ?? "" });
  const current = input({ type: "password", autocomplete: "current-password", maxlength: 128 });
  const password = input({ type: "password", autocomplete: "new-password", maxlength: 128 });
  const again = input({ type: "password", autocomplete: "new-password", maxlength: 128 });
  const error = h("p", { class: "error-text", role: "alert" });
  const status = h("p", { class: "tori-login__ok", role: "status" });
  const intro = info.username
    ? info.linked
      ? "Tài khoản gắn với Google nên đổi được mà không cần mật khẩu cũ (quên mật khẩu thì đặt lại ở đây)."
      : null
    : "Đặt tên đăng nhập và mật khẩu để lần sau đăng nhập không cần Google. Vẫn là tài khoản này, cùng dữ liệu.";

  form.querySelector(".tori-dialog__title")!.textContent = info.username
    ? "Đổi tên đăng nhập / mật khẩu"
    : "Đặt tên đăng nhập và mật khẩu";
  loading.replaceWith(
    ...[
      intro ? h("p", { class: "muted" }, intro) : null,
      h("label", { class: "field" }, h("span", {}, "Tên đăng nhập"), username),
      needCurrent ? h("label", { class: "field" }, h("span", {}, "Mật khẩu hiện tại"), current) : null,
      h("label", { class: "field" }, h("span", {}, "Mật khẩu mới"), password),
      h("label", { class: "field" }, h("span", {}, "Nhập lại mật khẩu mới"), again),
      h("small", { class: "muted" }, RULES),
      error,
      status,
    ].filter((n): n is HTMLElement => n !== null),
  );
  saveBtn.disabled = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = status.textContent = "";
    if (password.value !== again.value) {
      error.textContent = "Hai lần nhập mật khẩu mới không khớp.";
      return;
    }
    try {
      await api.post("/api/auth/password", {
        username: username.value,
        password: password.value,
        current_password: needCurrent ? current.value : null,
      });
    } catch (err) {
      error.textContent = (err as Error).message;
      return;
    }
    // tài khoản tự đăng ký: tên hiển thị là username, tải lại để thanh tiêu đề đúng tên mới
    if (needCurrent) location.reload();
    else {
      status.textContent = "Đã lưu.";
      setTimeout(close, 900);
    }
  });
  username.focus();
}
