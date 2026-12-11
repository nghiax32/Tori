import "@tori/ui/style.css";
import "./style.css";
import {
  api,
  ApiError,
  getMeta,
  h,
  mountHeader,
  openLoginDialog,
  peekCache,
  setCacheUser,
  swrGet,
  type AuthConfig,
  type Me,
} from "@tori/ui";
import { FindBar, highlight, queryWords } from "./find";
import { renderStructured, updatedLine, type Structure } from "./reader";

type Edition = "morning" | "weekly" | "tech";

interface BulletinSummary {
  id: number;
  edition: Edition;
  bulletin_date: string;
  title: string;
}

interface Bulletin extends BulletinSummary {
  html: string;
  structure: Structure | null;
  received_at: string;
}

interface Status {
  configured: boolean;
  last_run_at: string | null;
  last_ok: boolean | null;
  last_error: string | null;
  last_added: number;
  next_run_at: string | null;
}

const EDITION: Record<Edition, string> = {
  morning: "🗞️ Thời sự",
  weekly: "📰 Tổng hợp tuần",
  tech: "💻 Công nghệ",
};
const WEEKDAYS = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];

/** "2026-11-13" -> "Thứ sáu, 13/11/2026" */
function dayLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${WEEKDAYS[new Date(y, m - 1, d).getDay()]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}

/** Giờ Việt Nam, VD "08:00 13/11" */
function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

class NewsView {
  private items: BulletinSummary[] = [];
  private selectedId: number | null = null;
  private query = "";
  private loadSeq = 0;
  private disposeReader: (() => void) | null = null;
  private readonly list = h("nav", { class: "news-list card", "aria-label": "Các bản tin" });
  private readonly reader = h("article", { class: "news-reader card" });
  private readonly status = h("div", { class: "news-status" });
  private readonly find = new FindBar();
  private readonly syncBtn = h("button", { class: "btn btn-sm", type: "button" }, "Quét ngay") as HTMLButtonElement;

  constructor(private readonly root: HTMLElement) {
    // Bản tin đang đọc và ô tìm kiếm nằm trên URL (?id=12&tim=nvidia) để F5 vẫn giữ nguyên
    const params = new URLSearchParams(location.search);
    this.selectedId = Number(params.get("id")) || null;
    this.query = params.get("tim")?.trim() ?? "";
  }

  start(): void {
    let timer: number | undefined;
    const search = h("input", {
      class: "input",
      type: "search",
      placeholder: "Tìm trong bản tin, VD: nvidia, lãi suất",
      "aria-label": "Tìm trong bản tin",
      value: this.query,
    }) as HTMLInputElement;
    search.addEventListener("input", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        this.query = search.value.trim();
        this.syncUrl();
        void this.loadList();
      }, 200);
    });
    // Enter / Shift+Enter: sang chỗ khớp tiếp theo / trước đó trong bản tin đang đọc
    search.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      this.find.go(e.shiftKey ? -1 : 1);
    });

    this.syncBtn.addEventListener("click", async () => {
      this.syncBtn.disabled = true;
      this.syncBtn.textContent = "Đang quét…";
      try {
        this.renderStatus(await api.post<Status>("/api/sync"));
        await this.loadList();
      } finally {
        this.syncBtn.disabled = false;
        this.syncBtn.textContent = "Quét ngay";
      }
    });

    this.root.replaceChildren(
      h(
        "div",
        { class: "news" },
        h("div", { class: "news-toolbar" }, h("div", { class: "news-search" }, search), this.status, this.syncBtn),
        h("div", { class: "news-layout" }, this.list, this.reader),
        this.find.el,
      ),
    );
    void swrGet<Status>("/api/status", undefined, (s) => this.renderStatus(s));
    void this.loadList();
  }

  private syncUrl(): void {
    const url = new URL(location.href);
    if (this.selectedId) url.searchParams.set("id", String(this.selectedId));
    else url.searchParams.delete("id");
    if (this.query) url.searchParams.set("tim", this.query);
    else url.searchParams.delete("tim");
    history.replaceState(history.state, "", url);
  }

  private renderStatus(s: Status): void {
    const parts: (Node | string)[] = [];
    if (!s.configured) {
      parts.push(h("span", { class: "error-text" }, "Chưa cấu hình Gmail. Xem docs/deploy.md, mục Gmail."));
    } else if (s.last_ok === false && s.last_error) {
      parts.push(h("span", { class: "error-text" }, s.last_error));
    } else if (s.last_run_at) {
      parts.push(`Quét lúc ${timeLabel(s.last_run_at)}` + (s.last_added ? `, thêm ${s.last_added} bản tin` : ""));
    }
    if (s.next_run_at) parts.push(h("span", { class: "muted" }, `Lần tới: ${timeLabel(s.next_run_at)}`));
    this.status.replaceChildren(...parts.flatMap((p, i) => (i ? [" · ", p] : [p])));
  }

  private async loadList(): Promise<void> {
    const seq = ++this.loadSeq;
    let first = true;
    await swrGet<BulletinSummary[]>("/api/bulletins", { q: this.query }, (items) => {
      if (seq !== this.loadSeq) return;
      const prev = this.selectedId;
      this.items = items;
      if (!items.some((b) => b.id === this.selectedId)) this.selectedId = items[0]?.id ?? null;
      this.renderList();
      // danh sách mới tải về chỉ khác bản đã lưu: không mở lại bản tin đang đọc
      if (first || this.selectedId !== prev) void this.loadBulletin();
      first = false;
    });
  }

  private renderList(): void {
    if (!this.items.length) {
      this.list.replaceChildren(
        h("p", { class: "muted news-empty" }, this.query ? "Không có bản tin nào khớp." : "Chưa có bản tin nào."),
      );
      return;
    }
    // Gom theo ngày: mỗi ngày một dòng, nút Thời sự / Công nghệ. Tổng hợp tuần là một dòng riêng,
    // đứng trên ngày cuối tuần (bulletin_date là ngày cuối tuần)
    const rows = new Map<string, BulletinSummary[]>();
    for (const b of this.items) {
      const key = b.edition === "weekly" ? `weekly:${b.id}` : b.bulletin_date;
      rows.set(key, [...(rows.get(key) ?? []), b]);
    }
    const select = (b: BulletinSummary) => {
      this.selectedId = b.id;
      this.renderList();
      void this.loadBulletin(true);
    };
    this.list.replaceChildren(
      h(
        "ul",
        { class: "news-days" },
        ...[...rows].map(([day, bulletins]) =>
          bulletins[0].edition === "weekly" ? this.weeklyRow(bulletins[0], select) : h(
            "li",
            { class: "news-day" },
            h("span", { class: "news-day__date" }, dayLabel(day)),
            h(
              "span",
              { class: "news-day__editions" },
              ...(["morning", "tech"] as Edition[]).map((edition) => {
                const b = bulletins.find((x) => x.edition === edition);
                if (!b) {
                  return h("span", { class: `news-edition news-edition--none news-edition--${edition}` }, EDITION[edition]);
                }
                return h(
                  "button",
                  {
                    type: "button",
                    class: `news-edition news-edition--${edition}${b.id === this.selectedId ? " is-active" : ""}`,
                    "aria-pressed": b.id === this.selectedId ? "true" : "false",
                    title: b.title,
                    onclick: () => select(b),
                  },
                  EDITION[edition],
                );
              }),
            ),
          ),
        ),
      ),
    );
  }

  private weeklyRow(b: BulletinSummary, select: (b: BulletinSummary) => void): HTMLElement {
    const [y, m, d] = b.bulletin_date.split("-").map(Number);
    const start = new Date(y, m - 1, d - 6);
    const range = `${String(start.getDate()).padStart(2, "0")}/${String(start.getMonth() + 1).padStart(2, "0")} – ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
    const active = b.id === this.selectedId;
    return h(
      "li",
      { class: "news-day news-day--weekly" },
      h(
        "button",
        {
          type: "button",
          class: `news-weekly${active ? " is-active" : ""}`,
          "aria-pressed": active ? "true" : "false",
          title: b.title,
          onclick: () => select(b),
        },
        h("span", { class: "news-weekly__label" }, EDITION.weekly),
        h("span", { class: "news-weekly__range" }, range),
      ),
    );
  }

  private async loadBulletin(scroll = false): Promise<void> {
    this.syncUrl();
    if (!this.selectedId) {
      this.reader.replaceChildren(h("p", { class: "muted" }, "Chọn một bản tin để đọc."));
      this.find.set([], false);
      return;
    }
    const id = this.selectedId;
    await swrGet<Bulletin>(`/api/bulletins/${id}`, undefined, (b) => {
      if (id !== this.selectedId) return;
      this.disposeReader?.();
      this.disposeReader = null;
      const body = h("div", { class: "news-body" });
      if (b.structure) {
        // Bài đã tách mục: mục lục + thẻ tin
        const view = renderStructured(b.structure);
        this.disposeReader = view.dispose;
        body.append(...view.nodes);
      } else {
        body.innerHTML = b.html; // HTML do backend dựng từ markdown: đã escape HTML trong bài, chặn link javascript:
      }
      this.reader.replaceChildren(
        h("h1", { class: "news-title" }, b.title),
        h("p", { class: "muted news-meta" }, `${EDITION[b.edition]} · nhận lúc ${timeLabel(b.received_at)}`),
        b.structure ? updatedLine(b.structure) ?? "" : "",
        body,
      );
      const marks = highlight(this.reader, queryWords(this.query), ".news-toc");
      const jumped = this.find.set(marks, !!this.query);
      if (scroll && !jumped) this.reader.scrollIntoView({ behavior: "smooth", block: "start" });
      scroll = false;
    });
  }
}

async function boot() {
  const main = document.getElementById("main")!;
  const [meta, auth, me] = await Promise.all([
    getMeta(),
    api.get<AuthConfig>("/api/auth/config"),
    api.get<Me>("/api/auth/me").catch((e) => {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }),
  ]);
  mountHeader(document.getElementById("header")!, {
    hubUrl: meta.hub_url,
    appName: "Bản tin",
    user: me,
    onLogout: async () => {
      await api.post("/api/auth/logout");
      location.reload();
    },
    onLogin: () => openLoginDialog(auth, location.pathname + location.search),
  });

  if (!me) {
    main.replaceChildren(h("p", { class: "muted news-gate" }, "Đăng nhập để xem bản tin."));
    return;
  }
  setCacheUser(me.sub);
  // Chỉ chủ được xem. Đã xem được ở lần trước (có trạng thái đã lưu): mở luôn, kiểm tra ở nền
  const gate = api.get<Status>("/api/status").then(
    () => null,
    (e) => {
      if (e instanceof ApiError && e.status === 403) return e.message;
      throw e;
    },
  );
  const denied = (message: string | null) => {
    if (message) main.replaceChildren(h("p", { class: "muted news-gate" }, message));
    return message !== null;
  };
  if (peekCache<Status>("/api/status") === undefined) {
    if (denied(await gate)) return;
  } else {
    void gate.then(denied);
  }
  new NewsView(main).start();
}

boot().catch((err: Error) => {
  document.getElementById("main")!.replaceChildren(h("p", { class: "error-text" }, `Không tải được: ${err.message}`));
});
