import { h } from "./dom";

/**
 * Giao diện sáng/tối. Người dùng chọn "Tự động" (theo máy), "Sáng" hoặc "Tối"; lựa chọn lưu trong
 * cookie ở domain gốc nên hub và mọi app dùng chung. <html data-theme="light|dark"> luôn là giao
 * diện đang hiện; script nhỏ do vite.base.ts chèn vào <head> đặt sẵn trước khi trang vẽ (không nháy).
 */
export type ThemePref = "auto" | "light" | "dark";

const COOKIE = "tori_theme";
const darkScheme = matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  const m = document.cookie.match(/(?:^|; )tori_theme=(light|dark)(?:;|$)/);
  return m ? (m[1] as ThemePref) : "auto";
}

function applyTheme(pref: ThemePref = getThemePref()): void {
  const theme = pref === "auto" ? (darkScheme.matches ? "dark" : "light") : pref;
  if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
}

/** Lưu lựa chọn vào cookie domain gốc (lấy từ hubUrl; localhost thì chỉ host hiện tại). */
export function setThemePref(pref: ThemePref, hubUrl: string): void {
  const url = new URL(hubUrl, location.href);
  const host = url.hostname;
  const domain = host === "localhost" || /^[\d.]+$|:/.test(host) ? "" : `; domain=${host}`;
  const secure = url.protocol === "https:" ? "; secure" : "";
  const value = pref === "auto" ? "; max-age=0" : "; max-age=34560000"; // 400 ngày, mức tối đa trình duyệt cho phép
  document.cookie = `${COOKIE}=${pref === "auto" ? "" : pref}; path=/${domain}${value}; samesite=lax${secure}`;
  applyTheme(pref);
}

let watching = false;
/** Theo dõi máy đổi sáng/tối (khi chọn Tự động) và lựa chọn đổi ở tab/app khác (khi quay lại tab). */
function watchTheme(): void {
  if (watching) return;
  watching = true;
  darkScheme.addEventListener("change", () => applyTheme());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") applyTheme();
  });
}

const icon = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS: Record<ThemePref, string> = {
  auto: icon('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>'),
  light: icon(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  dark: icon('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
};
const LABELS: Record<ThemePref, string> = { auto: "Tự động (theo máy)", light: "Sáng", dark: "Tối" };
const ORDER: ThemePref[] = ["auto", "light", "dark"];

/** Nút trên thanh tiêu đề: bấm mở danh sách Tự động / Sáng / Tối để chọn. */
export function createThemeToggle(hubUrl: string): HTMLElement {
  watchTheme();
  applyTheme();
  const btn = h("button", {
    type: "button",
    class: "btn btn-ghost btn-sm btn-icon tori-theme-btn",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
  });
  const items = ORDER.map((pref) => {
    const item = h(
      "button",
      { type: "button", class: "tori-theme-menu__item", role: "menuitemradio", "data-pref": pref },
      h("span", { class: "tori-theme-menu__icon" }),
      h("span", { class: "tori-theme-menu__label" }, LABELS[pref]),
      h("span", { class: "tori-theme-menu__check", "aria-hidden": "true" }, "✓"),
    );
    (item.firstChild as HTMLElement).innerHTML = ICONS[pref];
    item.addEventListener("click", () => {
      setThemePref(pref, hubUrl);
      render();
      close(true);
    });
    return item;
  });
  const menu = h("div", { class: "tori-theme-menu", role: "menu", "aria-label": "Giao diện", hidden: true }, ...items);
  const wrap = h("div", { class: "tori-theme" }, btn, menu);

  const render = () => {
    const pref = getThemePref();
    btn.innerHTML = ICONS[pref];
    const label = `Giao diện: ${LABELS[pref]}`;
    btn.title = label;
    btn.setAttribute("aria-label", label);
    for (const item of items) item.setAttribute("aria-checked", String(item.dataset.pref === pref));
  };
  const onOutside = (e: PointerEvent) => {
    if (!wrap.contains(e.target as Node)) close(false);
  };
  const open = () => {
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside);
    items.find((i) => i.getAttribute("aria-checked") === "true")?.focus();
  };
  function close(focusBtn: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside);
    if (focusBtn) btn.focus();
  }

  btn.addEventListener("click", () => (menu.hidden ? open() : close(false)));
  wrap.addEventListener("keydown", (e) => {
    if (menu.hidden) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") close(true);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length].focus();
    } else if (e.key === "Home") items[0].focus();
    else if (e.key === "End") items[items.length - 1].focus();
    else return;
    e.preventDefault();
  });
  // Tab ra khỏi menu: đóng (bấm chuột ra ngoài đã có pointerdown lo)
  wrap.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !wrap.contains(e.relatedTarget as Node)) close(false);
  });
  document.addEventListener("visibilitychange", () => btn.isConnected && render());
  render();
  return wrap;
}
