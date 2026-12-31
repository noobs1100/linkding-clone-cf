// Copy assets, unused tags and bundles after a bookmark import, in either direction.
// Each request is pinned to one configured API base, including pagination.
import { createHash } from "node:crypto";
import { normalize } from "../src/common.js";
const apply = process.argv.includes("--apply");
const withFiles = process.argv.includes("--files");
function client(prefix) {
  const raw = process.env[prefix + "_URL"],
    token = process.env[prefix + "_TOKEN"];
  if (!raw || !token)
    throw Error("Set " + prefix + "_URL and " + prefix + "_TOKEN");
  const root = new URL(raw.replace(/\/+$/, "") + "/api/");
  if (
    root.protocol !== "https:" &&
    !["127.0.0.1", "localhost", "[::1]"].includes(root.hostname)
  )
    throw Error("Use HTTPS or a loopback address.");
  const call = async (path, body) => {
    const url = new URL(path, root);
    if (!url.href.startsWith(root.href))
      throw Error("Unexpected pagination URL");
    const headers = { Authorization: "Token " + token };
    if (body && !(body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      body,
      headers,
      redirect: "error",
    });
    if (!res.ok)
      throw Error(prefix + " " + url.pathname + " returned " + res.status);
    return res;
  };
  async function all(path) {
    const result = [];
    while (path) {
      const page = await (await call(path)).json();
      result.push(...page.results);
      path = page.next;
    }
    return result;
  }
  async function bookmarks() {
    return [
      ...(await all("bookmarks/")),
      ...(await all("bookmarks/archived/")),
    ];
  }
  return { root, call, all, bookmarks };
}
const from = client("SOURCE"),
  to = client("TARGET");
if (from.root.href === to.root.href)
  throw Error("Choose two different installations");
let skipped = 0;
function skip(message) {
  skipped++;
  console.warn(message);
}
for (const resource of ["tags/", "bundles/"]) {
  const targets = await to.all(resource);
  const key = (o) =>
    resource === "tags/"
      ? o.name.toLowerCase()
      : JSON.stringify([
          o.name,
          o.search,
          o.all_tags,
          o.any_tags,
          o.excluded_tags,
          o.filter_shared,
          o.filter_unread,
        ]);
  const known = new Set(targets.map(key));
  let count = 0;
  for (const entry of await from.all(resource)) {
    if (known.has(key(entry))) continue;
    if (apply) {
      const {
        name,
        search,
        any_tags,
        all_tags,
        excluded_tags,
        filter_unread,
        filter_shared,
      } = entry;
      await to.call(resource, {
        name,
        search,
        any_tags,
        all_tags,
        excluded_tags,
        filter_unread,
        filter_shared,
      });
    }
    known.add(key(entry));
    count++;
  }
  console.log(resource, count, apply ? "added" : "to add");
}
async function bytes(client, path) {
  const res = await client.call(path);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 1500000) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const hash = (b) => createHash("sha256").update(b).digest("hex");
if (withFiles) {
  const dest = new Map(
    (await to.bookmarks()).map((b) => [normalize(b.url), b]),
  );
  let count = 0,
    total = 0;
  for (const b of await from.bookmarks()) {
    const target = dest.get(normalize(b.url));
    if (!target) {
      skip("Missing destination for bookmark " + b.id);
      continue;
    }
    const path = "bookmarks/" + b.id + "/assets/",
      out = "bookmarks/" + target.id + "/assets/";
    const assets = await from.all(path);
    if (!assets.length) continue;
    const known = new Set();
    for (const file of await to.all(out)) {
      if (file.status !== "complete") continue;
      const data = await bytes(to, out + file.id + "/download/");
      if (data) known.add(hash(data));
    }
    for (const file of assets) {
      if (file.status !== "complete") {
        skip("Incomplete asset " + file.id);
        continue;
      }
      const data = await bytes(from, path + file.id + "/download/");
      if (!data?.length) {
        skip("Empty or oversized asset " + file.id);
        continue;
      }
      const digest = hash(data);
      if (known.has(digest)) continue;
      if (apply) {
        const form = new FormData();
        form.set(
          "file",
          new File([data], file.display_name, { type: file.content_type }),
        );
        if (
          file.asset_type === "snapshot" &&
          file.content_type === "text/html"
        ) {
          form.set("url", target.url);
          await to.call("bookmarks/singlefile/", form);
        } else await to.call(out + "upload/", form);
      }
      known.add(digest);
      count++;
      total += data.length;
    }
  }
  console.log(count, "files", total, "bytes", apply ? "copied" : "to copy");
}
if (!apply) console.log("Dry run. Specify --apply to write to the target.");
if (skipped) process.exitCode = 2;
