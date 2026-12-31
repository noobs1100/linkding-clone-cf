// Only fetch public web hostnames. Each redirect passes through the same checks.
export function webURL(s, base) {
  try {
    const u = new URL(s, base);
    if (
      !["https:", "http:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !u.hostname.includes(".") ||
      /^\d+\.\d+\.\d+\.\d+$|:|\.(local|internal|localhost|invalid|test|onion)\.?$/.test(
        u.hostname,
      )
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
export async function remote(c, url) {
  const signal = AbortSignal.timeout(4500);
  for (let n = 0; n < 4; n++) {
    const target = webURL(url);
    if (!target || new URL(target).hostname === c.url.hostname) return null;
    const res = await fetch(target, {
      redirect: "manual",
      signal,
      headers: { "User-Agent": "Linkding/1.47" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      url = new URL(res.headers.get("location"), target).href;
      continue;
    }
    return res.ok ? res : null;
  }
}
export async function metadata(c, url) {
  const result = { url, title: "", description: "", preview_image: null };
  try {
    const response = await remote(c, url);
    if (!response?.headers.get("content-type")?.includes("text/html"))
      return result;
    let title = "",
      og = "",
      done = false,
      bytes = 0;
    const reader = new HTMLRewriter()
      .on("title", {
        text(t) {
          title += t.text;
        },
      })
      .on("meta", {
        element(el) {
          const key = (
            el.getAttribute("property") ||
            el.getAttribute("name") ||
            ""
          ).toLowerCase();
          const content = el.getAttribute("content") || "";
          if (key === "og:title") og = content;
          if (
            key === "description" ||
            (key === "og:description" && !result.description)
          )
            result.description = content;
          if (key === "og:image" && content)
            result.preview_image = webURL(content, url);
        },
      })
      .on("body", {
        element() {
          done = true;
        },
      })
      .transform(response)
      .body.getReader();
    while (!done && bytes < 196608) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
    }
    await reader.cancel();
    result.title = (title.trim() || og).slice(0, 512);
    result.description = result.description.trim().slice(0, 8192);
  } catch {
    /* A slow or unreachable page must not prevent a save. */
  }
  return result;
}
export async function picture(c, id, kind) {
  const b = await c
    .stmt(`SELECT url,preview,shared,EXISTS(
      SELECT 1 FROM picture_misses m WHERE m.bookmark=b.id AND m.kind=?
      AND m.url=b.url AND m.retry_after>unixepoch()
    ) AS missing FROM bookmarks b WHERE id=?`, kind, id)
    .first();
  if (
    !b ||
    (!c.auth &&
      !(
        b.shared &&
        c.profile.enable_sharing &&
        c.profile.enable_public_sharing
      ))
  )
    return new Response(null, { status: 404 });
  const miss = () => new Response(null, {
    status: 404,
    headers: {"Cache-Control": "private, max-age=900", Vary: "Cookie, Authorization"},
  });
  if (b.missing) return miss();
  let target = kind === "favicon" ? webURL("/favicon.ico", b.url) : b.preview;
  if (!target && kind === "preview") {
    target = (await metadata(c, b.url)).preview_image;
    if (target)
      await c
        .stmt(
          "UPDATE bookmarks SET preview=? WHERE id=? AND url=?",
          target,
          id,
          b.url,
        )
        .run();
  }
  try {
    const res = target && (await remote(c, target));
    const type = res?.headers?.get("content-type")?.split(";")[0];
    if (
      /^image\/(jpeg|webp|png|gif|x-icon|vnd.microsoft.icon|avif)$/.test(type)
    )
      return new Response(res.body, {
        headers: {
          "content-type": type,
          "cache-control": "private, max-age=86400",
          vary: "Cookie, Authorization",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    await res?.body?.cancel();
  } catch {}
  await c.stmt(`INSERT OR REPLACE INTO picture_misses(bookmark,kind,url,retry_after)
    SELECT id,?,url,unixepoch()+3600 FROM bookmarks WHERE id=? AND url=?`,
    kind,id,b.url).run();
  if (kind === "preview" && target)
    await c.stmt("UPDATE bookmarks SET preview=NULL WHERE id=? AND preview=?", id,target).run();
  return miss();
}
