import { h } from "@tori/ui";

/** Một ký tự về dạng tìm kiếm như backend (news/parser.py normalize): chữ thường, bỏ dấu, đ -> d */
function fold(ch: string): string {
  if (ch === "đ" || ch === "Đ") return "d";
  return ch.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
}

/** Các từ trong ô tìm kiếm, đã bỏ dấu, không trùng */
export function queryWords(q: string): string[] {
  return [...new Set(q.split(/\s+/).map((w) => [...w].map(fold).join("")).filter(Boolean))];
}

/**
 * Bọc mọi chỗ khớp (không phân biệt dấu, hoa/thường) trong `root` bằng <mark class="news-hit">,
 * bỏ qua phần tử khớp `skip`. Trả về các <mark> theo thứ tự trong trang.
 */
export function highlight(root: HTMLElement, words: string[], skip: string): HTMLElement[] {
  if (!words.length) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);

  const marks: HTMLElement[] = [];
  for (const node of nodes) {
    const src = node.data;
    // chữ đã bỏ dấu, và vị trí trong chữ gốc của từng ký tự đã bỏ dấu
    let folded = "";
    const at: number[] = [];
    for (let i = 0; i < src.length; ) {
      const ch = String.fromCodePoint(src.codePointAt(i)!);
      const f = fold(ch);
      for (let k = 0; k < f.length; k++) at.push(i);
      folded += f;
      i += ch.length;
    }
    at.push(src.length);

    const ranges: [number, number][] = [];
    for (const w of words) {
      for (let i = folded.indexOf(w); i !== -1; i = folded.indexOf(w, i + 1)) ranges.push([i, i + w.length]);
    }
    if (!ranges.length) continue;
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }

    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const [a, b] of merged) {
      const start = at[a];
      const end = at[b];
      frag.append(src.slice(pos, start));
      const mark = h("mark", { class: "news-hit" }, src.slice(start, end));
      marks.push(mark);
      frag.append(mark);
      pos = end;
    }
    frag.append(src.slice(pos));
    node.replaceWith(frag);
  }
  return marks;
}

/** Thanh nổi "3 / 17 ▲ ▼": đếm chỗ khớp trong bản tin đang đọc và nhảy qua lại giữa chúng */
export class FindBar {
  private marks: HTMLElement[] = [];
  private index = -1;
  private readonly label = h("span", { class: "news-find__count", "aria-live": "polite" });
  private readonly prev = h(
    "button",
    { class: "btn btn-ghost btn-sm", type: "button", title: "Chỗ khớp trước (Shift+Enter)", "aria-label": "Chỗ khớp trước" },
    "▲",
  );
  private readonly next = h(
    "button",
    { class: "btn btn-ghost btn-sm", type: "button", title: "Chỗ khớp tiếp theo (Enter)", "aria-label": "Chỗ khớp tiếp theo" },
    "▼",
  );
  readonly el = h("div", { class: "news-find", hidden: true }, this.label, this.prev, this.next);

  constructor() {
    this.prev.addEventListener("click", () => this.go(-1));
    this.next.addEventListener("click", () => this.go(1));
  }

  /** Đặt các chỗ khớp mới; có chỗ khớp thì nhảy tới chỗ đầu tiên và trả về true */
  set(marks: HTMLElement[], active: boolean): boolean {
    this.marks = marks;
    this.index = -1;
    this.el.hidden = !active;
    this.prev.disabled = this.next.disabled = marks.length < 2;
    if (!marks.length) {
      this.label.textContent = "Không thấy trong bài";
      return false;
    }
    this.go(1);
    return true;
  }

  go(step: number): void {
    const n = this.marks.length;
    if (!n) return;
    this.marks[this.index]?.classList.remove("is-current");
    this.index = (((this.index + step) % n) + n) % n;
    const mark = this.marks[this.index];
    mark.classList.add("is-current");
    // chỗ khớp nằm trong phần đang thu gọn (VD danh sách nguồn): mở ra
    for (let d = mark.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
    mark.scrollIntoView({ block: "center", behavior: "smooth" });
    this.label.textContent = `${this.index + 1} / ${n}`;
  }
}
