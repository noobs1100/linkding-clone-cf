import { api } from "./api.js";
import { identify, authPage } from "./auth.js";
import { bookmarks } from "./bookmarks.js";
import { settings, bundles, tags } from "./settings.js";
import { templates } from "./templates.generated.js";
import { defaults, escape } from "./html.js";
import { download, list } from "./data.js";
import { missing, method, json, redirect } from "./common.js";
import { picture } from "./web.js";

function render(c, name, vars = {}, status = 200) {
  const user = {
    is_authenticated: c.auth,
    username: c.auth ? c.owner.username : "",
  };
  const request = {
    user,
    path: c.path,
    user_profile: c.auth ? c.profile : defaults,
    GET: { urlencode: c.url.searchParams.toString() },
  };
  const body = templates[name + ".html"]({
    user,
    request,
    app_version: "1.47.0",
    ...vars,
  });
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
async function feed(c) {
  const match = c.path.match(
    /^\/feeds\/(?:([a-f0-9]{40}(?:[a-f0-9]{8})?)\/)?(all|unread|shared)$/,
  );
  if (!match || (!match[1] && match[2] !== "shared")) missing();
  c.auth = !!match[1];
  if (
    c.auth &&
    !(await c.stmt("SELECT 1 FROM owner WHERE feed_key=?", match[1]).first())
  )
    missing();
  const q = { ...c.q };
  if (match[2] === "unread") q.unread = "yes";
  const { results } = await list(
    c,
    match[2] === "shared" ? "shared" : "",
    q,
    Math.min(500, Math.max(1, parseInt(q.limit) || 100)),
    0,
  );
  const items = results
    .map(
      (b) =>
        `<item><title>${escape(b.title || b.url)}</title><link>${escape(b.url)}</link><guid>${escape(b.url)}</guid><description>${escape(b.description)}</description><pubDate>${new Date(b.date_added).toUTCString()}</pubDate>${b.tag_names.map((t) => "<category>" + escape(t) + "</category>").join("")}</item>`,
    )
    .join("");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Linkding</title><link>${c.url.origin}/bookmarks</link><description>Linkding bookmarks</description>${items}</channel></rss>`,
    { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } },
  );
}
async function route(c) {
  const { path, url } = c;
  if (path === "/health") {
    try {
      await c.stmt("SELECT 1 FROM owner").first();
      return json({ version: "1.47.0", status: "healthy" });
    } catch {
      return json({ version: "1.47.0", status: "unhealthy" }, 500);
    }
  }
  if (path === "/manifest.json")
    return json({
      name: "Linkding",
      short_name: "Linkding",
      start_url: "/bookmarks",
      display: "standalone",
      icons: [192, 512].map((n) => ({
        src: "/static/logo-" + n + ".png",
        sizes: n + "x" + n,
        type: "image/png",
      })),
    });
  if (path === "/opensearch.xml")
    return new Response(
      templates["opensearch.xml"]({
        base_url: url.origin + "/",
        bookmarks_url: url.origin + "/bookmarks",
      }),
      { headers: { "Content-Type": "application/opensearchdescription+xml" } },
    );
  if (c.isAPI && c.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Headers": "Authorization,Content-Type,Accept",
        "Access-Control-Allow-Methods":
          "GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS",
      },
    });
  await identify(c);
  if (c.isAPI) {
    if (!c.auth && path !== "/api/bookmarks/shared")
      return json(
        { detail: "Authentication credentials were not provided." },
        401,
      );
    return api(c);
  }
  if (path === "/login") return authPage(c);
  if (path === "/")
    return redirect(
      c.auth
        ? "/bookmarks"
        : c.profile.enable_sharing && c.profile.enable_public_sharing
          ? "/bookmarks/shared"
          : "/login/",
    );
  if (path.startsWith("/feeds/")) return feed(c);
  const pic = path.match(/^\/static\/(favicon|preview)\/(\d+)$/);
  if (pic) return picture(c, pic[2], pic[1]);
  if (
    !c.auth &&
    !(
      path === "/bookmarks/shared" &&
      c.profile.enable_sharing &&
      c.profile.enable_public_sharing
    )
  )
    return redirect(
      "/login/?next=" + encodeURIComponent(url.pathname + url.search),
    );
  if (["/logout", "/change-password", "/password-change-done"].includes(path))
    return authPage(c);
  if (path.startsWith("/settings")) return settings(c);
  if (path.startsWith("/bookmarks")) return bookmarks(c);
  if (path.startsWith("/tags")) return tags(c);
  if (path.startsWith("/bundles")) return bundles(c);
  if (path === "/custom_css")
    return new Response(c.profile.custom_css, {
      headers: { "Content-Type": "text/css" },
    });
  const reader = path.match(/^\/assets\/(\d+)\/read$/);
  if (reader) {
    if (
      !(await c
        .stmt(
          "SELECT id FROM assets WHERE id=? AND asset_type='snapshot'",
          reader[1],
        )
        .first())
    )
      missing();
    const page = c.render("bookmarks/read");
    page.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    return page;
  }
  const asset = path.match(/^\/assets\/(\d+)$/);
  if (asset) {
    method(c, "GET");
    return download(c, asset[1], null, true);
  }
  missing();
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url),
      path = url.pathname.replace(/\/+$/, "") || "/",
      db = env.DB;
    const c = {
      url,
      path,
      db,
      ctx,
      req,
      q: Object.fromEntries(url.searchParams),
      isAPI: path === "/api" || path.startsWith("/api/"),
      method: req.method === "HEAD" ? "GET" : req.method,
      stmt: (sql, ...args) =>
        args.length ? db.prepare(sql).bind(...args) : db.prepare(sql),
    };
    c.render = (...args) => render(c, ...args);
    let res;
    try {
      res = await route(c);
    } catch (e) {
      if (e instanceof Response) res = e;
      else {
        console.error(e.stack);
        res = json({ detail: "Internal server error." }, 500);
      }
    }
    if (c.isAPI) {
      res.headers.set("Access-Control-Allow-Origin", "*");
      if (res.status === 401) res.headers.set("WWW-Authenticate", "Token");
    }
    if (!res.headers.has("cache-control"))
      res.headers.set("Cache-Control", "private, no-store");
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Referrer-Policy", "same-origin");
    if (!res.headers.has("Content-Security-Policy"))
      res.headers.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      );
    return req.method === "HEAD" ? new Response(null, res) : res;
  },
};
