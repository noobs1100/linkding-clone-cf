import {
  missing,
  required,
  invalid,
  json,
  method,
  noContent,
  tagName,
  now,
  autoTags,
} from "./common.js";
import { metadata } from "./web.js";
import {
  save,
  one,
  existing,
  list,
  assetFields,
  download,
  upload,
  saveBundle,
  reorder,
} from "./data.js";
export async function input(c) {
  if (c.req.headers.get("content-type")?.includes("application/json")) {
    let data;
    try {
      data = await c.req.json();
    } catch {
      throw json({ detail: "JSON parse error." }, 400);
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      invalid("non_field_errors", "Expected an object.");
    return data;
  }
  if (
    !/^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(
      c.req.headers.get("content-type") || "",
    )
  )
    throw json({ detail: "Unsupported media type." }, 415);
  const form = await c.req.formData();
  const data = Object.fromEntries(form);
  if (form.has("tag_names")) data.tag_names = form.getAll("tag_names");
  return data;
}
// Django REST Framework drops exactly-zero microseconds on the wire.
// Keep fixed-width timestamps in storage for indexed range comparisons.
function apiRecord(row) {
  if (!row) return row;
  for (const key of ["date_added", "date_modified", "date_created"])
    if (typeof row[key] === "string") row[key] = row[key].replace(/\.000000Z$/, "Z");
  return row;
}
function response(data, status) {
  if (data.results) data.results.forEach(apiRecord);
  if (data.bookmark) apiRecord(data.bookmark);
  return json(apiRecord(data), status);
}
export async function api(c) {
  const { path, q, stmt, db, profile } = c;
  const limit = Math.min(
    Math.max(parseInt(q.limit) || 100, 1),
    path.startsWith("/api/tags") ? 10000 : 1000,
  );
  const offset = Math.max(0, parseInt(q.offset) || 0);
  function page(count, results) {
    function link(n) {
      const url = new URL(c.url);
      url.searchParams.set("limit", limit);
      if (n) url.searchParams.set("offset", n);
      else url.searchParams.delete("offset");
      return url.href;
    }
    return response({
      count,
      next: offset + limit < count ? link(offset + limit) : null,
      previous: offset ? link(Math.max(0, offset - limit)) : null,
      results,
    });
  }
  async function paginate(select, sql, args, order) {
    const [totals, items] = await db.batch([
      stmt("SELECT count(*) n " + sql, ...args),
      stmt(
        "SELECT " +
          select +
          " " +
          sql +
          " ORDER BY " +
          order +
          " LIMIT ? OFFSET ?",
        ...args,
        limit,
        offset,
      ),
    ]);
    return page(totals.results[0].n, items.results);
  }
  if (path === "/api") {
    method(c, "GET");
    return response({});
  }
  if (path === "/api/user/profile") {
    method(c, "GET");
    const fields = [
      "theme",
      "bookmark_date_display",
      "bookmark_link_target",
      "web_archive_integration",
      "tag_search",
      "enable_sharing",
      "enable_public_sharing",
      "enable_favicons",
      "display_url",
      "permanent_notes",
      "search_preferences",
    ];
    return response({
      ...Object.fromEntries(fields.map((k) => [k, profile[k]])),
      version: "1.47.0",
    });
  }
  if (path === "/api/bookmarks/check") {
    method(c, "GET");
    const [bookmark, meta] = await Promise.all([
      existing(c, q.url),
      metadata(c, q.url || ""),
    ]);
    return response({
      bookmark,
      metadata: meta,
      auto_tags: autoTags(profile.auto_tagging_rules, q.url),
    });
  }
  if (path === "/api/bookmarks/singlefile") {
    method(c, "POST");
    const { file, url } = await input(c);
    if (!file || !url)
      return response(
        { error: "Both 'url' and 'file' parameters are required." },
        400,
      );
    if (file.size > 1500000)
      invalid("file", "Maximum file size is 1,500,000 bytes.");
    const b =
      (await existing(c, url)) || (await save(c, { url }, null, true, true));
    await upload(c, b.id, file, true);
    return response({ message: "Snapshot uploaded successfully." }, 201);
  }
  const assets = path.match(
    /^\/api\/bookmarks\/(\d+)\/assets(?:\/(upload|\d+)(\/download)?)?$/,
  );
  if (assets) {
    const [, bookmark, key, action] = assets;
    required(
      await stmt("SELECT id FROM bookmarks WHERE id=?", bookmark).first(),
    );
    if (key === "upload") {
      method(c, "POST");
      return response(await upload(c, bookmark, (await input(c)).file), 201);
    }
    if (action) {
      method(c, "GET");
      return download(c, key, bookmark);
    }
    if (!key) {
      method(c, "GET");
      return paginate(
        assetFields,
        "FROM assets WHERE bookmark=?",
        [bookmark],
        "id",
      );
    }
    method(c, "GET", "DELETE");
    const a = required(
      await stmt(
        "SELECT " + assetFields + " FROM assets WHERE id=? AND bookmark=?",
        key,
        bookmark,
      ).first(),
    );
    if (c.method === "GET") return response(a);
    await stmt("DELETE FROM assets WHERE id=?", key).run();
    return noContent();
  }
  const bookmarks = path.match(/^\/api\/bookmarks(?:\/(archived|shared))?$/);
  if (bookmarks) {
    method(c, "GET", ...(bookmarks[1] ? [] : ["POST"]));
    if (c.method === "POST")
      return response(
        await save(c, await input(c), null, !("disable_scraping" in q)),
        201,
      );
    try {
      const { count, results } = await list(c, bookmarks[1], q, limit, offset);
      return page(count, results);
    } catch (error) {
      if (error instanceof Response && error.status === 400) return page(0, []);
      throw error;
    }
  }
  const item = path.match(
    /^\/api\/bookmarks\/(\d+)(?:\/(archive|unarchive))?$/,
  );
  if (item) {
    const [, id, action] = item;
    if (action) {
      method(c, "POST");
      required(
        await stmt(
          "UPDATE bookmarks SET is_archived=?,date_modified=? WHERE id=? RETURNING id",
          +(action === "archive"),
          now(),
          id,
        ).first(),
      );
      return noContent();
    }
    method(c, "GET", "PATCH", "PUT", "DELETE");
    if (c.method === "GET") return response(await one(c, id));
    if (c.method === "DELETE") {
      required(
        await stmt("DELETE FROM bookmarks WHERE id=? RETURNING id", id).first(),
      );
      return noContent();
    }
    const data = await input(c);
    if (c.method === "PUT" && !data.url)
      invalid("url", "This field is required.");
    return response(await save(c, data, id));
  }
  const resource = path.match(/^\/api\/(tags|bundles)(?:\/(\d+))?$/);
  if (resource) {
    const [, table, id] = resource,
      isTag = table === "tags",
      cols = isTag ? "id,name,date_added" : "*";
    if (!id) {
      method(c, "GET", "POST");
      if (c.method === "GET")
        return paginate(cols, "FROM " + table, [], isTag ? "id" : '"order",id');
      const data = await input(c);
      if (!isTag) return response(await saveBundle(c, data), 201);
      const name = tagName(data.name);
      await stmt(
        "INSERT OR IGNORE INTO tags(name,slug,date_added) VALUES(?,?,?)",
        name,
        name.toLowerCase(),
        now(),
      ).run();
      return response(
        await stmt(
          "SELECT " + cols + " FROM tags WHERE slug=?",
          name.toLowerCase(),
        ).first(),
        201,
      );
    }
    method(c, "GET", "DELETE", ...(isTag ? [] : ["PUT", "PATCH"]));
    const obj = required(
      await stmt(
        "SELECT " + cols + " FROM " + table + " WHERE id=?",
        id,
      ).first(),
    );
    if (c.method === "GET") return response(obj);
    if (c.method === "DELETE") {
      if (isTag) await stmt("DELETE FROM tags WHERE id=?", id).run();
      else await reorder(c, id);
      return noContent();
    }
    return response(await saveBundle(c, await input(c), id));
  }
  missing();
}
