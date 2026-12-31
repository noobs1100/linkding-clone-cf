import {
  json,
  rows,
  method,
  missing,
  redirect,
  tagName,
  required,
  splitTags,
  now,
  invalid,
} from "./common.js";
import { form, defaults, choices, paginate } from "./html.js";
import { random, token } from "./auth.js";
import { parseBookmarks, header, exportRow } from "./netscape.js";
import {
  serialize,
  projection,
  saveStatements,
  saveBundle,
  reorder,
} from "./data.js";
import { context } from "./bookmarks.js";

async function transfer(c) {
  const { req, db, stmt, q } = c;
  if (c.path === "/settings/export") {
    method(c, "GET");
    const get = async (after) =>
      (
        await rows(
          stmt(
            projection + " FROM bookmarks b WHERE id>? ORDER BY id LIMIT 100",
            after,
          ),
        )
      ).map((b) => serialize(c, b));
    if ("after" in q) return json(await get(Number(q.after) || 0));
    const encoder = new TextEncoder();
    let after = 0;
    return new Response(
      new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(encoder.encode(header));
        },
        async pull(ctrl) {
          const data = await get(after);
          if (!data.length) {
            ctrl.enqueue(encoder.encode("</DL><p>\n"));
            ctrl.close();
            return;
          }
          after = data.at(-1).id;
          ctrl.enqueue(encoder.encode(data.map(exportRow).join("")));
        },
      }),
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": 'attachment; filename="bookmarks.html"',
        },
      },
    );
  }
  method(c, "POST");
  const isJSON = req.headers.get("content-type")?.includes("application/json");
  let data;
  if (isJSON) data = await req.json();
  else {
    const f = await req.formData(),
      file = f.get("import_file");
    if (!file?.size) invalid("import_file", "Choose a bookmark file.");
    data = parseBookmarks(await file.text(), f.has("map_private_flag"));
  }
  if (!Array.isArray(data) || !data.length || data.length > (isJSON ? 20 : 200))
    invalid("import_file", "Use Settings in a browser for larger files.");
  // Validate before submitting a transaction so a malformed URL doesn't block other records.
  const failed = [];
  for (let i = 0; i < data.length; i += 20) {
    const ops = [];
    for (let index = i; index < Math.min(i + 20, data.length); index++) {
      try {
        if (!data[index]?.url) invalid("url", "Missing URL.");
        ops.push(...saveStatements(c, data[index], null, true));
      } catch (e) {
        if (!(e instanceof Response) || e.status !== 400) throw e;
        failed.push({ index, reason: await e.json() });
      }
    }
    if (ops.length) await db.batch(ops);
  }
  const count = data.length - failed.length;
  return isJSON
    ? json({ count, failed })
    : redirect(
        "/settings/general?imported=" + count + "&skipped=" + failed.length,
      );
}
export async function settings(c) {
  const { path, stmt, render, profile, q, url } = c;
  if (["/settings/import", "/settings/export"].includes(path))
    return transfer(c);
  if (path.startsWith("/settings/integrations")) {
    const create = path.endsWith("/create-api-token");
    if (create && c.method === "GET")
      return render("settings/create_api_token_modal");
    const ctx = { application_url: url.origin + "/bookmarks/new" };
    if (path === "/settings/integrations") method(c, "GET");
    else {
      method(c, "POST");
      const data = Object.fromEntries(await c.req.formData());
      if (create) {
        ctx.api_token_name = String(data.name || "API Token").slice(0, 128);
        ctx.api_token_key = await token(c, ctx.api_token_name);
        ctx.api_success_message = "API token created.";
      } else if (path.endsWith("/delete-api-token")) {
        await stmt("DELETE FROM tokens WHERE id=?", data.token_id).run();
        ctx.api_success_message = "API token deleted.";
      } else if (path.endsWith("/rotate-feed")) {
        await stmt("UPDATE owner SET feed_key=?", random(20)).run();
        return redirect("/settings/integrations");
      } else missing();
    }
    ctx.api_tokens = await rows(
      stmt("SELECT id,name,created FROM tokens ORDER BY id"),
    );
    const base =
      url.origin +
      "/feeds/" +
      (await stmt("SELECT feed_key FROM owner").first()).feed_key;
    return render("settings/integrations", {
      ...ctx,
      all_feed_url: base + "/all",
      unread_feed_url: base + "/unread",
      shared_feed_url: base + "/shared",
      public_shared_feed_url: url.origin + "/feeds/shared",
    });
  }
  if (path === "/settings/update") {
    method(c, "POST");
    const data = Object.fromEntries(await c.req.formData());
    for (const [k, v] of Object.entries(defaults)) {
      if (typeof v === "boolean") profile[k] = k in data;
      else if (choices[k] && Object.hasOwn(choices[k], data[k]))
        profile[k] = data[k];
      else if (typeof v === "number" && data[k] !== undefined)
        profile[k] = Math.min(
          k === "items_per_page" ? Number.MAX_SAFE_INTEGER : 50,
          Math.max(k === "items_per_page" ? 10 : 1, parseInt(data[k]) || v),
        );
      else if (!choices[k] && typeof v === "string")
        profile[k] = String(data[k] || "").slice(0, 65536);
    }
    if (!profile.enable_sharing) profile.enable_public_sharing = false;
    await stmt("UPDATE owner SET profile=?", JSON.stringify(profile)).run();
    return redirect("/settings/general?saved=1");
  }
  if (!["/settings", "/settings/general"].includes(path)) missing();
  return render("settings/general", {
    form: form(profile),
    has_snapshot_support: true,
    version_info: "1.47.0 (Cloudflare)",
    success_message: q.saved
      ? "Settings saved."
      : q.imported
        ? "Imported " +
          q.imported +
          " bookmarks. Skipped " +
          (q.skipped || 0) +
          "."
        : "",
  });
}
function success(text) {
  return [{ tags: "success", toString: () => text }];
}
async function tagError(c, data, obj, errors) {
  const name = obj.id ? "tags/edit" : c.path.slice(1);
  const html = await c
    .render(name, { form: form(data, errors), tag: obj })
    .text();
  return new Response(
    '<turbo-stream action="replace" target="tag-modal"><template>' +
      html +
      "</template></turbo-stream>",
    {
      headers: { "content-type": "text/vnd.turbo-stream.html; charset=utf-8" },
    },
  );
}
export async function tags(c) {
  const { stmt, db, path, render, q } = c;
  method(c, "GET", "POST");
  const edit = path.match(/^\/tags\/(\d+)\/edit$/);
  const obj = edit
    ? required(
        await stmt("SELECT id,name FROM tags WHERE id=?", edit[1]).first(),
      )
    : {};
  if (c.method === "POST") {
    const data = Object.fromEntries(await c.req.formData());
    if (path === "/tags" && data.delete_tag)
      await stmt("DELETE FROM tags WHERE id=?", data.delete_tag).run();
    else if (path === "/tags/merge") {
      const name = String(data.target_tag || "")
        .trim()
        .toLowerCase();
      const target = await stmt(
        "SELECT id FROM tags WHERE slug=?",
        name,
      ).first();
      const slugs = [
        ...new Set(splitTags(data.merge_tags).map((t) => t.toLowerCase())),
      ];
      const errors = {};
      if (!target)
        errors.target_tag = name
          ? 'Tag "' + name + '" does not exist.'
          : "This field is required.";
      if (!slugs.length) errors.merge_tags = "This field is required.";
      else if (slugs.includes(name))
        errors.merge_tags = "The target tag cannot be selected for merging.";
      else {
        const found = await rows(
          stmt(
            "SELECT slug FROM tags WHERE slug IN (SELECT value FROM json_each(?))",
            JSON.stringify(slugs),
          ),
        );
        const unknown = slugs.find((t) => !found.some((x) => x.slug === t));
        if (unknown)
          errors.merge_tags = 'Tag "' + unknown + '" does not exist.';
      }
      if (Object.keys(errors).length) return tagError(c, data, obj, errors);
      const match =
        "SELECT id FROM tags WHERE slug IN (SELECT value FROM json_each(?))";
      await db.batch([
        stmt(
          "INSERT OR IGNORE INTO bookmark_tags SELECT bookmark,? FROM bookmark_tags WHERE tag IN (" +
            match +
            ")",
          target.id,
          JSON.stringify(slugs),
        ),
        stmt(
          "DELETE FROM tags WHERE id IN (" + match + ")",
          JSON.stringify(slugs),
        ),
      ]);
    } else if (edit || path === "/tags/new") {
      if (!data.name?.trim())
        return tagError(c, data, obj, { name: "This field is required." });
      let name;
      try {
        name = tagName(data.name);
      } catch {
        return tagError(c, data, obj, {
          name: "Enter a single tag of up to 64 characters.",
        });
      }
      const slug = name.toLowerCase();
      if (
        await stmt(
          "SELECT id FROM tags WHERE slug=? AND id<>?",
          slug,
          obj.id || 0,
        ).first()
      )
        return tagError(c, data, obj, {
          name: 'Tag "' + name + '" already exists.',
        });
      if (edit)
        await stmt(
          "UPDATE tags SET name=?,slug=? WHERE id=?",
          name,
          slug,
          obj.id,
        ).run();
      else
        await stmt(
          "INSERT INTO tags(name,slug,date_added) VALUES(?,?,?)",
          name,
          slug,
          now(),
        ).run();
    } else missing();
    if (path === "/tags/new")
      return redirect(
        "/tags?created=" + encodeURIComponent(tagName(data.name)),
      );
    if (path === "/tags/merge") return redirect("/tags?merged=1");
    return redirect("/tags" + c.url.search);
  }
  if (edit || path === "/tags/new" || path === "/tags/merge")
    return render(edit ? "tags/edit" : path.slice(1), {
      tag: obj,
      form: form(obj),
    });
  if (path !== "/tags") missing();
  const sort = q.sort || "name-asc",
    unused = q.unused === "true";
  const order = sort.startsWith("count") ? "bookmark_count" : "slug";
  const size = c.profile.items_per_page;
  const sql = ` FROM (SELECT t.id,t.name,t.slug,count(bt.bookmark) bookmark_count FROM tags t LEFT JOIN bookmark_tags bt ON t.id=bt.tag GROUP BY t.id) WHERE instr(slug,?)>0 ${unused ? "AND bookmark_count=0" : ""}`;
  const search = (q.search || "").toLowerCase();
  const [total, count, page] = await db.batch([
    stmt("SELECT count(*) n FROM tags"),
    stmt("SELECT count(*) n" + sql, search),
    stmt(
      "SELECT *" +
        sql +
        " ORDER BY " +
        order +
        (sort.endsWith("desc") ? " DESC" : " ASC") +
        ",slug LIMIT ? OFFSET ?",
      search,
      size,
      Math.max(0, (parseInt(q.page) || 1) - 1) * size,
    ),
  ]);
  const n = count.results[0].n;
  return render("tags/index", {
    messages: q.created
      ? success('Tag "' + q.created + '" created successfully.')
      : q.merged
        ? success("Tags merged successfully.")
        : [],
    search: q.search,
    sort,
    unused_only: unused,
    total_tags: total.results[0].n,
    page: { object_list: page.results, paginator: { count: n } },
    ...paginate(q, n, size),
    pagination_frame: "tag-main",
  });
}
export async function bundles(c) {
  const { stmt, q, path, render } = c;
  const edit = path.match(/^\/bundles\/(\d+)\/edit$/);
  method(c, "GET", "POST");
  if (c.method === "POST") {
    const data = Object.fromEntries(await c.req.formData());
    if (path === "/bundles/action")
      await reorder(
        c,
        data.remove_bundle || data.move_bundle,
        data.remove_bundle ? undefined : data.move_position,
      );
    else if (edit || path === "/bundles/new") {
      try {
        await saveBundle(c, data, edit?.[1]);
      } catch (e) {
        if (e.status !== 400) throw e;
        const errors = await e.json();
        return render(
          edit ? "bundles/edit" : "bundles/new",
          {
            bundle: { id: edit?.[1] },
            form: form(data, errors),
            ...(await context(c, data)),
          },
          422,
        );
      }
      return redirect("/bundles?saved=1");
    } else missing();
    return redirect("/bundles");
  }
  if (path === "/bundles")
    return render("bundles/index", {
      messages: q.saved ? success("Bundle saved successfully.") : [],
      bundles: await rows(stmt('SELECT * FROM bundles ORDER BY "order",id')),
    });
  if (!edit && !["/bundles/new", "/bundles/preview"].includes(path)) missing();
  const terms = (q.q || "").split(/\s+/);
  const bundle = edit
    ? required(await stmt("SELECT * FROM bundles WHERE id=?", edit[1]).first())
    : {
        ...q,
        search: q.search || terms.filter((t) => !t.startsWith("#")).join(" "),
        all_tags:
          q.all_tags ||
          terms
            .filter((t) => t.startsWith("#"))
            .map((t) => t.slice(1))
            .join(" "),
      };
  return render(edit ? "bundles/edit" : path.slice(1), {
    bundle,
    form: form(bundle),
    ...(await context(c, bundle)),
  });
}
