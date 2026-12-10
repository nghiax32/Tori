import "@tori/ui/style.css";
import "./style.css";
import { api, ApiError, getMeta, h, mountHeader, openLoginDialog, type AuthConfig, type Me } from "@tori/ui";

interface AppInfo {
  name: string;
  title: string;
  description: string;
  icon: string;
  url: string;
}

async function boot() {
  const main = document.getElementById("main")!;
  const [meta, apps, auth, me] = await Promise.all([
    getMeta(),
    api.get<AppInfo[]>("/api/apps"),
    api.get<AuthConfig>("/api/auth/config"),
    // Phiên đăng nhập dùng chung với các app: đã đăng nhập ở app nào thì hub cũng thấy
    api.get<Me>("/api/auth/me").catch((e) => {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }),
  ]);
  mountHeader(document.getElementById("header")!, {
    hubUrl: meta.hub_url,
    user: me,
    onLogout: async () => {
      await api.post("/api/auth/logout");
      location.reload();
    },
    onLogin: () => openLoginDialog(auth, "/"),
  });

  main.replaceChildren(
    h(
      "section",
      { class: "hub" },
      h("h1", { class: "hub__title" }, "Tiện ích"),
      apps.length
        ? h(
            "div",
            { class: "tori-tiles" },
            ...apps.map((a) =>
              h(
                "a",
                { class: "card tori-tile", href: a.url },
                h("div", { class: "tori-tile__icon", "aria-hidden": "true" }, a.icon || "◻️"),
                h("h2", {}, a.title),
                h("p", { class: "muted" }, a.description),
              ),
            ),
          )
        : h("p", { class: "muted" }, "Chưa có ứng dụng nào."),
    ),
  );
}

boot().catch((err: Error) => {
  document.getElementById("main")!.replaceChildren(h("p", { class: "error-text" }, `Không tải được: ${err.message}`));
});
