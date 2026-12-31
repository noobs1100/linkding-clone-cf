import {
  now,
  timestamp,
  invalid,
  checkUrl,
  normalize,
  clean,
  tagPairs,
  autoTags,
  required,
  rows,
} from "./common.js";
import { filter } from "./search.js";
import { metadata, remote } from "./web.js";
export const projection = `SELECT b.*,(SELECT json_group_array(name) FROM tags t JOIN bookmark_tags bt ON bt.tag=t.id WHERE bt.bookmark=b.id) names`;
export function serialize(c, b) {
  if (!b) return null;
  const { names, normalized, preview, archive_url, ...fields } = b;
  const image = (kind) => c.url.origin + "/static/" + kind + "/" + b.id;
  return {
    ...fields,
    is_archived: !!b.is_archived,
    unread: !!b.unread,
    shared: !!b.shared,
    tag_names: JSON.parse(names).sort(),
    favicon_url: c.profile.enable_favicons ? image("favicon") : null,
    preview_image_url: c.profile.enable_preview_images
      ? image("preview")
      : null,
    // Linkding 1.47 BookmarkSerializer uses this Wayback lookup as a fallback.
    web_archive_snapshot_url:
      archive_url ||
      "https://web.archive.org/web/" +
        b.date_added.replace(/\D/g, "").slice(0, 14) +
        "/" +
        b.url,
    website_title: null,
    website_description: null,
  };
}
export async function one(c, id) {
  return serialize(
    c,
    required(
      await c.stmt(projection + " FROM bookmarks b WHERE id=?", id).first(),
    ),
  );
}
export async function existing(c, url) {
  if (!URL.canParse(url)) return null;
  return serialize(
    c,
    await c
      .stmt(projection + " FROM bookmarks b WHERE normalized=?", normalize(url))
      .first(),
  );
}
export async function list(c, mode, q, limit, offset, cloud = false, preview) {
  const bundle =
    preview ||
    (c.auth && q.bundle
      ? await c.stmt("SELECT * FROM bundles WHERE id=?", q.bundle).first()
      : null);
  const { sql, args, order } = filter(c, mode, q, bundle);
  const statements = [
    c.stmt("SELECT count(*) n" + sql, ...args),
    c.stmt(
      projection +
        (cloud && c.auth
          ? ",(SELECT max(a.id) FROM assets a WHERE a.bookmark=b.id AND a.asset_type='snapshot') latest_snapshot"
          : "") +
        sql +
        " ORDER BY " +
        order +
        " LIMIT ? OFFSET ?",
      ...args,
      limit,
      offset,
    ),
  ];
  if (cloud)
    statements.push(
      c.stmt(
        "SELECT DISTINCT t.name" +
          sql.replace(
            " WHERE ",
            " JOIN bookmark_tags bt ON bt.bookmark=b.id JOIN tags t ON t.id=bt.tag WHERE ",
          ) +
          " ORDER BY t.slug",
        ...args,
      ),
    );
  const [counts, page, tags] = await c.db.batch(statements);
  return {
    count: counts.results[0].n,
    results: page.results.map((b) => serialize(c, b)),
    tags: tags?.results.map((t) => t.name),
  };
}
function bool(x, key) {
  if ([true, 1, "1", "true", "on", "yes"].includes(x)) return 1;
  if ([false, 0, "0", "false", "off", "no"].includes(x)) return 0;
  invalid(key, "Must be a valid boolean.");
}
function date(s, key) {
  if (s === undefined) return now();
  if (typeof s !== "string" || !Number.isFinite(Date.parse(s)))
    invalid(key, "Datetime has wrong format.");
  return timestamp(s);
}
export function insertTags(c, pairs) {
  return c.stmt(
    `INSERT OR IGNORE INTO tags(slug,name,date_added) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)`,
    now(),
    JSON.stringify(pairs),
  );
}
// A single transaction changes both the bookmark and its complete set of tags.
export function saveStatements(c, data, id, importing = false) {
  const url = checkUrl(typeof data.url === "string" ? data.url.trim() : null),
    normalized = normalize(url);
  const title = clean(data.title === undefined ? "" : data.title, "title", 512);
  const desc = clean(
    data.description === undefined ? "" : data.description,
    "description",
  );
  const notes = clean(data.notes === undefined ? "" : data.notes, "notes");
  const tags = tagPairs(data.tag_names === undefined ? [] : data.tag_names);
  if (!importing)
    tags.push(...tagPairs(autoTags(c.profile.auto_tagging_rules, url)));
  const params = [
    url,
    normalized,
    title,
    desc,
    importing && data.notes ? data.notes : notes,
    ...["is_archived", "unread", "shared"].map((k) =>
      bool(data[k] === undefined ? false : data[k], k),
    ),
    date(data.date_added, "date_added"),
    date(data.date_modified, "date_modified"),
  ];
  // Linkding accepts dates on creation, but a duplicate POST is an edit.
  const update = `title=excluded.title,description=excluded.description,notes=excluded.notes,unread=excluded.unread,shared=excluded.shared,date_modified=${importing ? "excluded.date_modified" : "?"}`;
  const main = id
    ? c.stmt(
        `UPDATE bookmarks SET preview=CASE WHEN url=? THEN preview END,url=?,normalized=?,title=?,description=?,notes=?,is_archived=?,unread=?,shared=?,date_added=?,date_modified=? WHERE id=?`,
        url,
        ...params,
        id,
      )
    : c.stmt(
        `INSERT INTO bookmarks(url,normalized,title,description,notes,is_archived,unread,shared,date_added,date_modified)
 VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(normalized) DO UPDATE SET ${update}${importing ? ",url=excluded.url,is_archived=excluded.is_archived,date_added=excluded.date_added" : ""}`,
        ...params,
        ...(importing ? [] : [now()]),
      );
  const ops = [
    main,
    c.stmt(
      "DELETE FROM bookmark_tags WHERE bookmark=(SELECT id FROM bookmarks WHERE normalized=?)",
      normalized,
    ),
  ];
  if (tags.length)
    ops.push(
      insertTags(c, tags),
      c.stmt(
        `INSERT INTO bookmark_tags(bookmark,tag) SELECT b.id,t.id FROM bookmarks b,tags t WHERE b.normalized=? AND t.slug IN (SELECT value FROM json_each(?))`,
        normalized,
        JSON.stringify(tags.map((t) => t[0])),
      ),
    );
  return ops;
}
export async function save(
  c,
  input,
  id,
  enhance = false,
  skipSnapshot = false,
) {
  if (!input?.url && !id) invalid("url", "This field is required.");
  const data = id
    ? { ...(await one(c, id)), ...input, date_modified: now() }
    : { ...input };
  checkUrl(data.url);
  if (enhance && (!data.title || !data.description)) {
    const meta = await metadata(c, data.url);
    data.title ??= "";
    data.description ??= "";
    data.title ||= meta.title;
    data.description ||= meta.description;
  }
  const ops = saveStatements(c, data, id);
  ops.push(
    c.stmt(
      projection + " FROM bookmarks b WHERE normalized=?",
      normalize(data.url),
    ),
  );
  try {
    const result = serialize(c, (await c.db.batch(ops)).at(-1).results[0]);
    if (
      !id &&
      !skipSnapshot &&
      c.profile.enable_automatic_html_snapshots &&
      !("disable_html_snapshot" in c.q)
    ) {
      c.ctx.waitUntil(
        snapshot(c, result).catch(() =>
          console.warn("Could not save snapshot for bookmark", result.id),
        ),
      );
    }
    if (
      !id &&
      c.profile.web_archive_integration === "enabled" &&
      /^https?:/.test(data.url)
    ) {
      c.ctx.waitUntil(
        fetch("https://web.archive.org/save/" + data.url, {
          redirect: "manual",
        })
          .then((res) => res.body?.cancel())
          .catch(() => {}),
      );
    }
    return result;
  } catch (err) {
    if (String(err).includes("UNIQUE"))
      invalid("url", "A bookmark with this URL already exists.");
    throw err;
  }
}
export async function saveBundle(c, input, id) {
  const b = {
    search: "",
    any_tags: "",
    all_tags: "",
    excluded_tags: "",
    filter_unread: "off",
    filter_shared: "off",
    ...(id
      ? required(await c.stmt("SELECT * FROM bundles WHERE id=?", id).first())
      : {}),
    ...input,
  };
  if (!b.name?.trim?.()) invalid("name", "This field is required.");
  const fields = [
    "name",
    "search",
    "any_tags",
    "all_tags",
    "excluded_tags",
    "filter_unread",
    "filter_shared",
  ];
  const vals = fields.map((k) =>
    clean(b[k], k, k.includes("tags") ? 1024 : 256),
  );
  for (const k of ["filter_unread", "filter_shared"])
    if (!["yes", "no", "off"].includes(b[k])) invalid(k, "Invalid choice.");
  const pos =
    b.order ??
    (await c.stmt('SELECT coalesce(max("order"),-1)+1 n FROM bundles').first())
      .n;
  if (!Number.isInteger(+pos)) invalid("order", "Expected an integer.");
  return id
    ? c
        .stmt(
          "UPDATE bundles SET " +
            fields.map((k) => k + "=?").join(",") +
            ',"order"=?,date_modified=? WHERE id=? RETURNING *',
          ...vals,
          +pos,
          now(),
          id,
        )
        .first()
    : c
        .stmt(
          "INSERT INTO bundles(" +
            fields.join(",") +
            ',"order",date_created,date_modified) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *',
          ...vals,
          +pos,
          now(),
          now(),
        )
        .first();
}
export async function reorder(c, id, position) {
  const ids = (
    await rows(c.stmt('SELECT id FROM bundles ORDER BY "order",id'))
  ).map((x) => x.id);
  if (!ids.includes(+id)) return;
  ids.splice(ids.indexOf(+id), 1);
  const ops = [];
  if (position === undefined)
    ops.push(c.stmt("DELETE FROM bundles WHERE id=?", id));
  else ids.splice(+position, 0, +id);
  ops.push(
    c.stmt(
      'UPDATE bundles SET "order"=(SELECT key FROM json_each(?) WHERE value=bundles.id)',
      JSON.stringify(ids),
    ),
  );
  await c.db.batch(ops);
}
export const assetFields =
  "id,bookmark,date_created,file_size,asset_type,content_type,display_name,status";
export async function upload(c, id, file, snapshot = false) {
  if (!(file instanceof File) || !file.size)
    invalid("file", "No file provided.");
  if (file.size > 1500000)
    invalid("file", "Maximum file size is 1,500,000 bytes.");
  const insert = c.stmt(
    `INSERT INTO assets(bookmark,date_created,file_size,asset_type,content_type,display_name,status,data) VALUES(?,?,?,?,?,?,'complete',?) RETURNING ${assetFields}`,
    id,
    now(),
    file.size,
    snapshot ? "snapshot" : "upload",
    snapshot ? "text/html" : file.type || "application/octet-stream",
    file.name.slice(0, 512),
    await file.arrayBuffer(),
  );
  const [added] = await c.db.batch([
    insert,
    c.stmt("UPDATE bookmarks SET date_modified=? WHERE id=?", now(), id),
  ]);
  return added.results[0];
}
export async function download(c, id, bookmark, inline = false) {
  const a = required(
    await c
      .stmt(
        "SELECT * FROM assets WHERE id=?" + (bookmark ? " AND bookmark=?" : ""),
        id,
        ...(bookmark ? [bookmark] : []),
      )
      .first(),
  );
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(a.content_type)
    ? a.content_type
    : "application/octet-stream";
  return new Response(new Uint8Array(a.data), {
    headers: {
      "content-type": type,
      "content-disposition":
        (inline ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(a.display_name),
      "content-security-policy":
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'",
    },
  });
}

export async function snapshot(c, b) {
  let response;
  try {
    response = await remote(c, b.url);
  } catch {}
  if (!response?.headers.get("content-type")?.includes("text/html"))
    invalid("snapshot", "Could not load HTML from this URL.");
  const reader = response.body.getReader(),
    parts = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > 1500000) {
      await reader.cancel();
      invalid("snapshot", "Page exceeds the 1.5 MB snapshot limit.");
    }
    parts.push(value);
  }
  const file = new File(
    parts,
    ["Snapshot", now().slice(0, 10)].join(" ") + ".html",
    { type: "text/html" },
  );
  await upload(c, b.id, file, true);
}
