"""Tách bản tin từ email "scheduled task completed" của Claude.

Email chỉ có phần HTML. Nội dung bản tin là markdown thô, chia thành các đoạn
<p style="...white-space:pre-line">; dòng đầu là tiêu đề, ví dụ
"Bản tin thời sự — Thứ Sáu, 13/11/2026".

Từ 23/12/2026 email chuyển sẵn markdown sang HTML: tên mục và chữ đậm thành <strong>, link thành
"Tên (url)", bảng thành các dòng "• Cột: giá trị · Cột: giá trị". Email kiểu này được đổi ngược về markdown.
"""

import email
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, datetime
from email import policy
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

_DATE = re.compile(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b")
_SPACES = re.compile(r"\s+")
_HEADING = re.compile(r"^\*\*([^*\n]+)\*\*[ \t]*(?:\n|$)")  # dòng đầu của đoạn chỉ có chữ đậm
_PLAIN_LINK = re.compile(r"[ \t]\((https?(?:\[://\]|://)(?:[^\s()]|\([^\s()]*\))+)\)")
# Chỗ bắt đầu tên nguồn: sau dấu tách "·", "—", "|", gạch đầu dòng, chữ đậm, hết câu hoặc ghi chú "(nguồn thứ cấp)"
_NAME_START = re.compile(r"^- |[·—|] |\*\* |[.!?…][\"”’)]* |\(nguồn thứ cấp\) ")


@dataclass(frozen=True)
class ParsedBulletin:
    edition: str  # morning (thời sự) | weekly | tech
    bulletin_date: date
    title: str
    body_md: str
    received_at: datetime


def normalize(text: str) -> str:
    """Chữ thường, bỏ dấu, đ -> d, gộp khoảng trắng: dùng để tìm kiếm không dấu."""
    s = text.replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return _SPACES.sub(" ", s).strip().casefold()


class _PreLineParagraphs(HTMLParser):
    """Gom chữ của các thẻ <p> có white-space:pre-line (nơi chứa markdown của bản tin); <strong> -> "**"."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.paragraphs: list[str] = []
        self.rendered = False  # email đã chuyển markdown sang HTML
        self._buf: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "p":
            style = (dict(attrs).get("style") or "").replace(" ", "").lower()
            self._buf = [] if "white-space:pre-line" in style else None
        elif tag == "br" and self._buf is not None:
            self._buf.append("\n")
        elif tag == "strong" and self._buf is not None:
            self._buf.append("**")
            self.rendered = True

    def handle_endtag(self, tag):
        if tag == "strong" and self._buf is not None:
            self._buf.append("**")
        if tag == "p" and self._buf is not None:
            self.paragraphs.append("".join(self._buf).strip())
            self._buf = None

    def handle_data(self, data):
        if self._buf is not None:
            self._buf.append(data)


def _restore_links(line: str) -> str:
    """ "Tóm tắt. CNBC (https://...) · AP (https://...)" -> "Tóm tắt. [CNBC](https://...) · [AP](https://...)"."""
    out, pos = [], 0
    for m in _PLAIN_LINK.finditer(line):
        before = line[pos : m.start()]
        start = max((s.end() for s in _NAME_START.finditer(before)), default=0)
        name = before[start:].strip()
        if not name or "[" in name or "]" in name:
            continue  # không rõ tên nguồn: giữ nguyên chữ
        url = m.group(1).replace("(", "%28").replace(")", "%29")
        out.append(f"{before[:start]}[{name}]({url})")
        pos = m.end()
    return "".join(out) + line[pos:]


def _restore_table(lines: list[str]) -> list[str] | None:
    """Các dòng "• Cột: giá trị · Cột: giá trị" -> bảng markdown; None nếu không phải bảng."""
    if not all(line.startswith("• ") for line in lines):
        return None
    rows = [[cell.partition(": ") for cell in line[2:].split(" · ")] for line in lines]
    columns = [name for name, _, _ in rows[0]]
    if len(columns) < 2 or any([name for name, sep, _ in row if sep] != columns for row in rows):
        return None
    table = [columns, ["---"] * len(columns), *([value for _, _, value in row] for row in rows)]
    return ["| " + " | ".join(cell.replace("|", "\\|") for cell in row) + " |" for row in table]


def _restore_markdown(paragraph: str) -> str:
    """Một đoạn của email đã chuyển sang HTML -> markdown như Claude viết."""
    paragraph, heading = paragraph.replace("\r\n", "\n"), ""
    if (m := _HEADING.match(paragraph)) and not m.group(1)[0].isdigit():
        title, rest = m.group(1).strip(), paragraph[m.end() :].strip()
        # Có nội dung liền bên dưới thì chỉ là tên mục khi mở đầu bằng biểu tượng ("⚠️ Chưa kiểm chứng")
        if not rest or not (title[0].isalnum() or title[0] in "\"“'(["):
            heading, paragraph = f"## {title}", rest
    lines = paragraph.split("\n")
    body = "\n".join(_restore_links(line) for line in _restore_table(lines) or lines)
    return "\n\n".join(part for part in (heading, body) if part)


def extract_markdown(html: str) -> str:
    parser = _PreLineParagraphs()
    parser.feed(html)
    paragraphs = [p for p in parser.paragraphs if p]
    if parser.rendered:
        paragraphs = [_restore_markdown(p) for p in paragraphs]
    return "\n\n".join(paragraphs)


def _edition(title: str) -> str | None:
    """Loại bản tin theo tiêu đề; None với bản tối (đã bỏ, không lưu nữa)."""
    t = normalize(title)
    if "tong hop tuan" in t:
        return "weekly"
    if "ban tin cong nghe" in t:
        return "tech"
    if "buoi toi" in t:
        return None
    return "morning"


def _bulletin_date(title: str, received_local: datetime) -> date:
    m = _DATE.search(title)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass
    return received_local.date()


def parse_message(raw: bytes, timezone: str) -> ParsedBulletin | None:
    """Email (dạng RFC 822) -> bản tin; None nếu email không chứa bản tin."""
    msg = email.message_from_bytes(raw, policy=policy.default)
    received_at = parsedate_to_datetime(msg["Date"]) if msg["Date"] else datetime.now(ZoneInfo("UTC"))
    received_local = received_at.astimezone(ZoneInfo(timezone))

    html_part = msg.get_body(("html",))
    if html_part is not None:
        markdown = extract_markdown(html_part.get_content())
    else:
        text_part = msg.get_body(("plain",))
        markdown = text_part.get_content().strip() if text_part is not None else ""
    if not markdown:
        return None

    first, _, rest = markdown.partition("\n")
    title = unescape(first).strip().strip("#* ")
    edition = _edition(title)
    if "ban tin" not in normalize(title) or edition is None:
        return None
    return ParsedBulletin(
        edition=edition,
        bulletin_date=_bulletin_date(title, received_local),
        title=title,
        body_md=rest.strip(),
        received_at=received_at,
    )
