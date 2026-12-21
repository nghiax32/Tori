import type { Me } from "./api";
import { openAccountDialog } from "./auth";
import { h } from "./dom";
import { createThemeToggle } from "./theme";

export interface HeaderOptions {
  hubUrl: string;
  appName?: string;
  user?: Me | null;
  onLogout?: () => void;
  /** Có thì hiện nút "Đăng nhập" khi chưa đăng nhập */
  onLogin?: () => void;
}

/** Đồng hồ giờ Việt Nam (Asia/Ho_Chi_Minh) theo đồng hồ máy người xem, nhảy đúng đầu mỗi giây. */
function createClock(): HTMLElement {
  const fmt = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const time = h("time", { class: "tori-clock__time" });
  const el = h(
    "div",
    { class: "tori-clock", title: "Giờ Việt Nam (Asia/Ho_Chi_Minh)" },
    time,
    h("span", { class: "tori-clock__zone" }, "GMT+7"),
  );
  let mounted = false;
  const tick = () => {
    if (el.isConnected) mounted = true;
    else if (mounted) return; // header đã bị thay: dừng đồng hồ
    // Mỗi chữ số một ô rộng cố định: font không có số rộng đều (tnum) nên giây nhảy làm đồng hồ co giãn
    time.replaceChildren(
      ...[...fmt.format(new Date())].map((c) => (/\d/.test(c) ? h("span", { class: "tori-clock__digit" }, c) : c)),
    );
    setTimeout(tick, 1000 - (Date.now() % 1000));
  };
  tick();
  return el;
}

/** Nút Đăng xuất: hiện chữ, màn rất hẹp (≤400px) chỉ hiện biểu tượng */
function createLogoutButton(onLogout: () => void): HTMLButtonElement {
  const icon = h("span", { class: "tori-header__logout-icon", "aria-hidden": "true" });
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>';
  return h(
    "button",
    { class: "btn btn-ghost btn-sm tori-header__logout", title: "Đăng xuất", "aria-label": "Đăng xuất", onclick: onLogout },
    icon,
    h("span", { class: "tori-header__logout-text" }, "Đăng xuất"),
  );
}

/** Thanh tiêu đề chung: "Tori / Tên app ........ avatar  Đăng xuất". */
export function mountHeader(target: HTMLElement, opts: HeaderOptions): void {
  const user = opts.user;
  const right = user
    ? h(
        "div",
        { class: "tori-header__user" },
        user.picture ? h("img", { class: "tori-avatar", src: user.picture, alt: "", referrerpolicy: "no-referrer" }) : null,
        h("span", { title: user.email }, user.name || user.email),
        // Đăng nhập đang tắt (app chạy một mình trên máy): không có Tài khoản / Đăng xuất
        user.local
          ? null
          : h(
              "button",
              {
                class: "btn btn-ghost btn-sm tori-header__account",
                title: "Tên đăng nhập và mật khẩu",
                "aria-label": "Tài khoản",
                onclick: () => void openAccountDialog(),
              },
              h("span", { class: "tori-header__account-icon", "aria-hidden": "true" }, "👤"),
              h("span", { class: "tori-header__account-text" }, "Tài khoản"),
            ),
        opts.onLogout && !user.local ? createLogoutButton(opts.onLogout) : null,
      )
    : opts.onLogin
      ? h("button", { class: "btn btn-sm", onclick: opts.onLogin }, "Đăng nhập")
      : null;

  target.replaceChildren(
    h(
      "header",
      { class: "tori-header" },
      h(
        "div",
        { class: "tori-header__inner" },
        h(
          "a",
          { class: "tori-header__brand", href: opts.hubUrl },
          h("span", { class: "tori-header__logo", "aria-hidden": "true" }, "🐦"),
          "Tori",
        ),
        opts.appName ? h("span", { class: "tori-header__sep", "aria-hidden": "true" }, "/") : null,
        opts.appName ? h("span", { class: "tori-header__app" }, opts.appName) : null,
        h("div", { class: "tori-header__spacer" }),
        createClock(),
        createThemeToggle(opts.hubUrl),
        right,
      ),
    ),
  );
}
