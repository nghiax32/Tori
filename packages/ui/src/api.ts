export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(ApiError.messageOf(detail) ?? `Lỗi ${status}`);
  }

  static messageOf(detail: unknown): string | undefined {
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object" && "message" in detail) return String(detail.message);
    if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg); // lỗi validate của FastAPI
    return undefined;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  if (method !== "GET") clearCache(); // ghi dữ liệu: bản đã lưu không còn đúng
  try {
    return await send<T>(method, url, body);
  } finally {
    if (method !== "GET") clearCache(); // cả bản do GET chạy song song lưu vào trong lúc ghi
  }
}

async function send<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.detail ?? data);
  return data as T;
}

export type Params = Record<string, string | number | boolean | null | undefined>;

function withParams(url: string, params?: Params): string {
  if (!params) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

export const api = {
  get: <T>(url: string, params?: Params) => request<T>("GET", withParams(url, params)),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body ?? {}),
  patch: <T>(url: string, body: unknown) => request<T>("PATCH", url, body),
  del: <T = void>(url: string) => request<T>("DELETE", url),
};

// ---------- cache "hiện ngay, cập nhật sau" ----------
// Kết quả GET lưu trong localStorage (riêng từng người dùng): mở lại trang thì hiện ngay bản lần trước,
// đồng thời tải bản mới từ server. Mọi lần ghi (POST/PATCH/DELETE, cả đăng xuất) xoá hết bản đã lưu.

const CACHE_PREFIX = "tori:cache:";
let cacheUser: string | null = null;
let cacheGen = 0; // tăng mỗi lần xoá: GET bắt đầu trước khi xoá thì không lưu kết quả

/** Bật cache cho người đang đăng nhập (`Me.sub`); chưa gọi thì không đọc/lưu gì. */
export function setCacheUser(sub: string | null): void {
  cacheUser = sub;
}

function cacheKey(url: string): string | null {
  return cacheUser ? `${CACHE_PREFIX}${cacheUser}:${url}` : null;
}

/** Kết quả đã lưu của GET `url` (lần mở trước), chưa có thì undefined. */
export function peekCache<T>(url: string, params?: Params): T | undefined {
  const key = cacheKey(withParams(url, params));
  if (!key) return undefined;
  try {
    const s = localStorage.getItem(key);
    return s === null ? undefined : (JSON.parse(s) as T);
  } catch {
    return undefined;
  }
}

/** GET như `api.get`, và lưu kết quả để lần sau `peekCache` đọc được. */
export async function getCached<T>(url: string, params?: Params): Promise<T> {
  const full = withParams(url, params);
  const gen = cacheGen;
  const data = await request<T>("GET", full);
  const key = cacheKey(full);
  if (key && gen === cacheGen) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      clearCache(); // đầy bộ nhớ hoặc trình duyệt chặn: bỏ cache, lần sau tải lại từ đầu
    }
  }
  return data;
}

/** Có bản đã lưu thì gọi `onData` ngay với bản đó; tải bản mới rồi gọi `onData` lần nữa nếu khác. */
export async function swrGet<T>(url: string, params: Params | undefined, onData: (data: T) => void): Promise<T> {
  const cached = peekCache<T>(url, params);
  if (cached !== undefined) onData(cached);
  const fresh = await getCached<T>(url, params);
  if (cached === undefined || JSON.stringify(fresh) !== JSON.stringify(cached)) onData(fresh);
  return fresh;
}

/** Xoá mọi kết quả đã lưu (của mọi người dùng trên trình duyệt này, chỉ trong app hiện tại). */
export function clearCache(): void {
  cacheGen++;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // trình duyệt chặn localStorage: không có gì để xoá
  }
}

export interface Meta {
  app: string;
  title: string;
  hub_url: string;
  env: string;
}

export interface Me {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
  /** Đăng nhập đang tắt (AUTH_DISABLED): app chạy một mình trên máy, không có Đăng xuất / Tài khoản */
  local?: boolean;
}

export interface AuthConfig {
  google: boolean;
  dev: boolean;
  password: boolean;
}

export const getMeta = () => api.get<Meta>("/api/meta");
