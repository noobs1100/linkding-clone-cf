import {
  now,
  method,
  missing,
  splitTags,
  tagPairs,
  redirect,
  rows,
  safePath,
  json,
} from "./common.js";
import { escape, form, paginate, trusted, choices } from "./html.js";
import {
  list,
  one,
  save,
  upload,
  assetFields,
  insertTags,
  snapshot,
} from "./data.js";
import { metadata } from "./web.js";
import { filter } from "./search.js";

const query = (q) => new URLSearchParams(q).toString();
const href = (path, q) => path + (query(q) ? "?" + query(q) : "");
const hidden = (q, keys) =>
  Object.entries(q)
    .filter(([k]) => keys.includes(k))
    .map(([k, v]) =>
      trusted(`<input type="hidden" name="${k}" value="${escape(v)}">`),
    );
function dateLabel(date, format) {
  if (format === "hidden") return "";
  const d = new Date(date),
    today = new Date();
  const days = Math.floor(+today / 86400000) - Math.floor(+d / 86400000);
  const weeks = Math.floor((today - d) / 604800000);
  const months =
    (today.getUTCFullYear() - d.getUTCFullYear()) * 12 +
    today.getUTCMonth() -
    d.getUTCMonth() -
    (today.getUTCDate() < d.getUTCDate() ? 1 : 0);
  if (days < 1) return "Today";
  if (days === 1) return "Yesterday";
  if (weeks < 1)
    return d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  if (format === "absolute")
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: "UTC",
    });
  const [unit, value] =
    months >= 12
      ? ["year", Math.floor(months / 12)]
      : months >= 1
        ? ["month", months]
        : ["week", weeks];
  return value + " " + unit + (value === 1 ? "" : "s") + " ago";
}
function radios(key, value) {
  return Object.entries(choices["filter_" + key]).map(([v, label], i) => {
    const id = "id_" + key + "_" + i;
    return {
      id_for_label: id,
      choice_label: i ? label : "Off",
      tag: trusted(
        `<input type="radio" id="${id}" name="${key}" value="${v}"${value === v ? " checked" : ""}>`,
      ),
    };
  });
}
const modeOf = (path) => path.split("/")[2] || "";
export async function context(c, preview) {
  const { stmt, path, profile: p, auth } = c;
  const { details, ...q } = c.q,
    mode = preview ? "" : modeOf(path),
    size = p.items_per_page;
  const prefs = {
    sort: "added_desc",
    shared: "off",
    unread: "off",
    ...(auth ? p.search_preferences : {}),
  };
  const search = preview ? {} : { ...prefs, ...q };
  const modified = ["sort", "shared", "unread"].filter(
    (k) => search[k] !== prefs[k],
  );
  const offset = Math.max(0, (parseInt(q.page) || 1) - 1) * size;
  let result, query_error_message;
  try {
    result = await list(c, mode, search, size, offset, !preview, preview);
  } catch (e) {
    if (e.status !== 400) throw e;
    query_error_message = "Check parentheses and operators.";
    result = { count: 0, results: [], tags: [] };
  }
  const base = href(path, q),
    action = href(path + "/action", q);
  const tagLink = (name) => {
    const words = (q.q || "").split(/\s+/).filter(Boolean);
    const key = "#" + name.toLowerCase(),
      selected = words.some((w) => w.toLowerCase() === key);
    const next = selected
      ? words.filter((w) => w.toLowerCase() !== key)
      : [...words, "#" + name];
    const params = { ...q, q: next.join(" ") };
    delete params.page;
    if (!params.q) delete params.q;
    return { name, selected, query_string: query(params) };
  };
  const groups = new Map(),
    selected_tags = [];
  for (const name of result.tags || []) {
    const tag = tagLink(name);
    if (tag.selected) {
      selected_tags.push(tag);
      continue;
    }
    const group =
      p.tag_grouping === "alphabetical" ? name[0].toLowerCase() : "";
    if (!groups.has(group))
      groups.set(group, { highlight_first_char: !!group, tags: [] });
    groups.get(group).tags.push(tag);
  }
  const items = result.results.map((b) => {
    const notes = b.notes && !p.permanent_notes,
      unread = auth && b.unread,
      shared = auth && p.enable_sharing && b.shared;
    return {
      ...b,
      title: b.title || b.url,
      owner: { username: c.owner.username },
      tags: b.tag_names.map(tagLink),
      details_url: href(path, { ...q, details: b.id }),
      is_editable: auth,
      display_date: dateLabel(b.date_added, p.bookmark_date_display),
      snapshot_url: b.latest_snapshot
        ? "/assets/" + b.latest_snapshot
        : b.web_archive_snapshot_url,
      snapshot_title: b.latest_snapshot
        ? "View latest snapshot"
        : "View snapshot on the Internet Archive Wayback Machine",
      favicon_file: b.favicon_url && "favicon/" + b.id,
      preview_image_file: b.preview_image_url && "preview/" + b.id,
      css_classes: [b.unread ? "unread" : "", b.shared ? "shared" : ""]
        .join(" ")
        .trim(),
      show_mark_as_read: unread,
      show_unshare: shared,
      show_notes_button: notes,
      has_extra_actions: notes || unread || shared,
    };
  });
  const bookmark_list = {
    search,
    items,
    is_empty: !result.count,
    bookmarks_total: result.count,
    query_is_valid: !query_error_message,
    query_error_message,
    list_title:
      mode === "archived"
        ? "Archived bookmarks"
        : mode === "shared"
          ? "Shared bookmarks"
          : "Bookmarks",
    bulk_edit_enabled: auth && mode !== "shared",
    bulk_edit_disabled_actions:
      mode === "archived" ? "bulk_archive" : "bulk_unarchive",
    is_preview: !!preview,
    link_target: p.bookmark_link_target,
    show_notes: p.permanent_notes,
    show_favicons: p.enable_favicons,
    show_preview_images: p.enable_preview_images,
    show_url: p.display_url,
    description_display: p.bookmark_description_display,
    description_max_lines: p.bookmark_description_max_lines,
    show_view_action: p.display_view_bookmark_action,
    show_edit_action: p.display_edit_bookmark_action,
    show_archive_action: p.display_archive_bookmark_action,
    show_remove_action: p.display_remove_bookmark_action,
    collapse_side_panel: p.collapse_side_panel,
    action_url: action,
    return_url: base,
  };
  const ctx = {
    page_title: bookmark_list.list_title + " - Linkding",
    mode,
    bookmark_list,
    ...paginate(q, result.count, size),
    tag_cloud: {
      groups: [...groups.values()],
      selected_tags,
      has_selected_tags: selected_tags.length,
    },
    search: {
      ...search,
      modified_params: modified,
      has_modified_preferences: modified.length,
    },
    search_form: {
      hidden_fields: hidden(q, [
        "user",
        "bundle",
        "sort",
        "shared",
        "unread",
        "modified_since",
        "added_since",
      ]),
    },
    preferences_form: {
      editable_fields:
        mode === "shared" ? ["sort"] : ["sort", "unread", "shared"],
      sort: { value: search.sort, id_for_label: "id_sort" },
      shared: radios("shared", search.shared),
      unread: radios("unread", search.unread),
      hidden_fields: hidden(q, ["q", "bundle", "user"]),
    },
  };
  if (auth && !preview && mode !== "shared" && !p.hide_bundles)
    ctx.bundles = {
      bundles: await rows(stmt('SELECT * FROM bundles ORDER BY "order"')),
      selected_bundle: { id: q.bundle },
    };
  if (details && !preview) {
    const b = await one(c, details);
    if (!auth && !(p.enable_sharing && p.enable_public_sharing && b.shared))
      missing();
    const assets = auth
      ? await rows(
          stmt(
            "SELECT " +
              assetFields +
              " FROM assets WHERE bookmark=? ORDER BY id DESC",
            b.id,
          ),
        )
      : [];
    ctx.details = {
      bookmark: {
        ...b,
        resolved_title: b.title || b.url,
        resolved_description: b.description,
        date_added: new Date(b.date_added).toLocaleString("en-US", {
          dateStyle: "long",
          timeStyle: "short",
        }),
        preview_image_file: b.preview_image_url && "preview/" + b.id,
      },
      close_url: base,
      edit_return_url: base,
      delete_url: action,
      action_url: href(path + "/action", { ...q, details }),
      profile: p,
      is_editable: auth,
      tags: b.tag_names.map(tagLink),
      web_archive_snapshot_url: b.web_archive_snapshot_url,
      preview_image_enabled: p.enable_preview_images,
      assets: assets.map((a) => ({ ...a, file: true })),
      latest_snapshot: assets.find((a) => a.asset_type === "snapshot"),
      snapshots_enabled: auth,
      uploads_enabled: auth,
    };
  }
  return ctx;
}
async function editor(c, id) {
  const { q, profile, render } = c;
  const back = safePath(q.return_url);
  const existing = id ? await one(c, id) : null;
  const data = existing
    ? { ...existing, tag_string: existing.tag_names.join(" ") }
    : {
        url: q.url,
        title: q.title,
        description: q.description,
        notes: q.notes,
        tag_string: q.tags,
        auto_close: "auto_close" in q,
        unread: profile.default_mark_unread,
        shared: profile.default_mark_shared,
      };
  const page = (data, err) =>
    render(
      "bookmarks/" + (id ? "edit" : "new"),
      { bookmark_id: id, return_url: back, form: form(data, err) },
      err ? 422 : 200,
    );
  if (c.method === "GET") return page(data);
  const d = Object.fromEntries(await c.req.formData());
  const fields = {
    url: d.url?.trim(),
    title: d.title,
    description: d.description,
    notes: d.notes,
    unread: !!d.unread,
    shared: profile.enable_sharing ? !!d.shared : existing?.shared || false,
    tag_names: splitTags(d.tag_string),
  };
  try {
    await save(c, fields, id);
  } catch (e) {
    if (e.status !== 400) throw e;
    return page(
      { ...d, id, auto_close: d.auto_close === "true" },
      {
        url: Object.values(await e.json())
          .flat()
          .join(" "),
      },
    );
  }
  return redirect(d.auto_close === "true" ? "/bookmarks/close" : back);
}
async function bulk(c, path, data) {
  const { stmt, db } = c;
  const action = data.get("bulk_action"),
    tags = tagPairs(splitTags(data.get("bulk_tag_string")));
  let ids = "SELECT value FROM json_each(?)",
    args = [JSON.stringify(data.getAll("bookmark_id").map(Number))];
  if (data.has("bulk_select_across")) {
    const q = { ...c.profile.search_preferences, ...c.q },
      bundle = q.bundle
        ? await stmt("SELECT * FROM bundles WHERE id=?", q.bundle).first()
        : null;
    const f = filter(c, modeOf(path), q, bundle);
    ids = "SELECT b.id" + f.sql;
    args = f.args;
  }
  const match = " WHERE id IN (" + ids + ")";
  const state = new Map([
    ["bulk_archive", "is_archived=1"],
    ["bulk_unarchive", "is_archived=0"],
    ["bulk_read", "unread=0"],
    ["bulk_unread", "unread=1"],
    ["bulk_share", "shared=1"],
    ["bulk_unshare", "shared=0"],
  ]);
  if (state.has(action))
    await stmt(
      "UPDATE bookmarks SET " + state.get(action) + ",date_modified=?" + match,
      now(),
      ...args,
    ).run();
  else if (action === "bulk_delete")
    await stmt("DELETE FROM bookmarks" + match, ...args).run();
  else if (["bulk_tag", "bulk_untag"].includes(action)) {
    const slugs = JSON.stringify(tags.map((t) => t[0]));
    const tagSet =
      "SELECT id FROM tags WHERE slug IN (SELECT value FROM json_each(?))";
    const ops = [
      stmt("UPDATE bookmarks SET date_modified=?" + match, now(), ...args),
    ];
    if (action === "bulk_tag")
      ops.push(
        insertTags(c, tags),
        stmt(
          "INSERT OR IGNORE INTO bookmark_tags SELECT b.id,t.id FROM (SELECT id FROM bookmarks" +
            match +
            ") b CROSS JOIN (" +
            tagSet +
            ") t",
          ...args,
          slugs,
        ),
      );
    else
      ops.push(
        stmt(
          "DELETE FROM bookmark_tags WHERE bookmark IN (" +
            ids +
            ") AND tag IN (" +
            tagSet +
            ")",
          ...args,
          slugs,
        ),
      );
    await db.batch(ops);
  } else if (action === "bulk_refresh") {
    const bookmarks = await rows(
      stmt("SELECT id,url FROM bookmarks" + match + " LIMIT 31", ...args),
    );
    if (bookmarks.length > 30)
      throw json({ detail: "Refresh up to 30 bookmarks at a time." }, 400);
    await Promise.all(
      bookmarks.map(async (b) => {
        const meta = await metadata(c, b.url);
        if (meta.title)
          await stmt(
            "UPDATE bookmarks SET title=?,description=?,preview=?,date_modified=? WHERE id=? AND url=?",
            meta.title,
            meta.description,
            meta.preview_image,
            now(),
            b.id,
            b.url,
          ).run();
      }),
    );
  }
}
async function action(c) {
  method(c, "POST");
  const { stmt, q } = c,
    path = c.path.slice(0, -7);
  const data = await c.req.formData();
  const d = Object.fromEntries(data);
  if ("bulk_execute" in d) await bulk(c, path, data);
  else if (d.remove) {
    await stmt("DELETE FROM bookmarks WHERE id=?", d.remove).run();
    delete q.details;
  } else if (d.create_html_snapshot)
    await snapshot(c, await one(c, d.create_html_snapshot));
  else if (d.remove_asset)
    await stmt(
      "DELETE FROM assets WHERE id=? AND bookmark=?",
      d.remove_asset,
      d.update_state,
    ).run();
  else if (d.upload_asset || d.upload_asset_file?.size)
    await upload(c, d.update_state, d.upload_asset_file);
  else if (d.update_state)
    await stmt(
      "UPDATE bookmarks SET is_archived=?,unread=?,shared=coalesce(?,shared),date_modified=? WHERE id=?",
      +!!d.is_archived,
      +!!d.unread,
      c.profile.enable_sharing ? +!!d.shared : null,
      now(),
      d.update_state,
    ).run();
  else
    for (const [k, change] of Object.entries({
      archive: "is_archived=1",
      unarchive: "is_archived=0",
      mark_as_read: "unread=0",
      unshare: "shared=0",
    }))
      if (d[k])
        await stmt(
          "UPDATE bookmarks SET " + change + ",date_modified=? WHERE id=?",
          now(),
          d[k],
        ).run();
  return redirect(href(path, q));
}
export async function bookmarks(c) {
  const { path, render } = c;
  method(c, "GET", "POST");
  if (path === "/bookmarks/close") return render("bookmarks/close");
  const edit = path.match(/^\/bookmarks\/(\d+)\/edit$/);
  if (edit || path === "/bookmarks/new") return editor(c, edit?.[1]);
  if (!/^\/bookmarks(\/(archived|shared))?(\/action)?$/.test(path)) missing();
  if (path.endsWith("/action")) return action(c);
  if (c.method === "POST") {
    const d = Object.fromEntries(await c.req.formData());
    const prefs = {
      sort: d.sort || "added_desc",
      unread: d.unread || "off",
      shared: d.shared || "off",
    };
    if (c.auth && "save" in d) {
      await c
        .stmt(
          "UPDATE owner SET profile=json_set(profile,'$.search_preferences',json(?))",
          JSON.stringify(prefs),
        )
        .run();
    }
    const q = { ...c.q, ...prefs };
    delete q.page;
    return redirect(href(path, q));
  }
  return render("bookmarks/bookmark_page", await context(c));
}
