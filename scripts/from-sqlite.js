// Offline converter for a single user from a Linkding 1.45 or 1.47 SQLite backup.
// Generate an inspectable, private D1 import. Never mutate the source DB.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { normalize, checkUrl, timestamp } from "../src/common.js";
import { defaults, choices } from "../src/html.js";

const [file, username, ...args] = process.argv.slice(2);
if (!username || args.some((arg) => !["--tokens", "--feed"].includes(arg)))
  throw Error(
    "Usage: node scripts/from-sqlite.js backup.sqlite3 USERNAME [--tokens] [--feed]",
  );
const source = new DatabaseSync(file, { readOnly: true });
const user = source
  .prepare("SELECT id FROM auth_user WHERE username=?")
  .get(username);
if (!user) throw Error("Unknown source user");
const read = (sql) => source.prepare(sql).all(user.id);
const profile =
  read("SELECT * FROM bookmarks_userprofile WHERE user_id=?")[0] || {};
const prefs = { ...defaults };
for (const [k, v] of Object.entries(defaults)) {
  if (profile[k] == null) continue;
  if (choices[k] && !Object.hasOwn(choices[k], profile[k])) continue;
  prefs[k] =
    typeof v === "boolean"
      ? !!profile[k]
      : typeof v === "object"
        ? JSON.parse(profile[k])
        : profile[k];
}
if (!Number.isSafeInteger(prefs.items_per_page) || prefs.items_per_page < 10)
  throw Error("Invalid source page size");
if (prefs.enable_sharing && prefs.enable_public_sharing)
  console.warn("Public sharing is enabled in this profile. Shared bookmarks will be public.");
const quote = (v) => {
  if (v == null) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v !== "string" || v.includes("\0"))
    throw Error("Unexpected value, conversion stopped");
  return "'" + v.replaceAll("'", "''") + "'";
};
const date = (s) => timestamp(s.replace(" ", "T") + "Z");
// The first statement deliberately violates the owner constraint for non-empty destinations.
const sql = [
  `INSERT INTO owner(id,username,salt,verifier,feed_key) SELECT 0,'','','','' WHERE NOT EXISTS(SELECT 1 FROM owner) OR EXISTS(SELECT 1 FROM bookmarks) OR EXISTS(SELECT 1 FROM tags) OR EXISTS(SELECT 1 FROM bundles) OR EXISTS(SELECT 1 FROM tokens);`,
];
function insert(table, cols, values) {
  const row =
    "INSERT INTO " +
    table +
    "(" +
    cols +
    ") VALUES(" +
    values.map(quote).join(",") +
    ");";
  if (Buffer.byteLength(row) > 99000)
    throw Error(
      "D1 SQL statement too large for " +
        table +
        " row " +
        values[0] +
        ". Use the HTML importer instead.",
    );
  sql.push(row);
}
const bookmarks = read("SELECT * FROM bookmarks_bookmark WHERE owner_id=?");
const urls = new Set();
for (const b of bookmarks) {
  const normalized = normalize(checkUrl(b.url));
  if (urls.has(normalized))
    throw Error(
      "Duplicate URL at bookmark " +
        b.id +
        ". Resolve duplicates before migrating.",
    );
  urls.add(normalized);
  const archive = /^https?:\/\//i.test(b.web_archive_snapshot_url)
    ? b.web_archive_snapshot_url
    : null;
  insert(
    "bookmarks",
    "id,url,normalized,title,description,notes,is_archived,unread,shared,date_added,date_modified,archive_url",
    [
      b.id,
      b.url,
      normalized,
      b.title,
      b.description,
      b.notes,
      b.is_archived,
      b.unread,
      b.shared,
      date(b.date_added),
      date(b.date_modified),
      archive,
    ],
  );
  insert("bookmark_legacy","bookmark,date_accessed,website_title,website_description,favicon_file,preview_image_file,url_normalized,original_url",[
    b.id,b.date_accessed,b.website_title,b.website_description,b.favicon_file,b.preview_image_file,b.url_normalized,b.url
  ]);
}
const tags = read("SELECT * FROM bookmarks_tag WHERE owner_id=?");
const slugs = new Set();
for (const t of tags) {
  const slug = t.name.toLowerCase();
  if (slugs.has(slug))
    throw Error("Duplicate tag at ID " + t.id + ". Merge duplicates first.");
  slugs.add(slug);
  insert("tags", "id,name,slug,date_added", [
    t.id,
    t.name,
    slug,
    date(t.date_added),
  ]);
}
for (const t of read(
  "SELECT bt.* FROM bookmarks_bookmark_tags bt JOIN bookmarks_bookmark b ON bt.bookmark_id=b.id WHERE b.owner_id=?",
))
  insert("bookmark_tags", "bookmark,tag", [t.bookmark_id, t.tag_id]);
const bundles = read("SELECT * FROM bookmarks_bookmarkbundle WHERE owner_id=?");
for (const b of bundles)
  insert(
    "bundles",
    'id,name,search,any_tags,all_tags,excluded_tags,filter_unread,filter_shared,"order",date_created,date_modified',
    [
      b.id,
      b.name,
      b.search,
      b.any_tags,
      b.all_tags,
      b.excluded_tags,
      b.filter_unread ?? "off",
      b.filter_shared ?? "off",
      b.order,
      date(b.date_created),
      date(b.date_modified),
    ],
  );
if (args.includes("--tokens"))
  for (const t of read("SELECT * FROM bookmarks_apitoken WHERE user_id=?")) {
    insert("tokens", "id,name,created,digest", [
      t.id,
      t.name,
      date(t.created),
      createHash("sha256").update(t.key).digest("hex"),
    ]);
  }
if (args.includes("--feed")) {
  const [feed] = read("SELECT key FROM bookmarks_feedtoken WHERE user_id=?");
  if (feed) {
    if (!/^[a-f0-9]{40}$/.test(feed.key))
      throw Error("Unexpected Linkding feed key format");
    sql.push("UPDATE owner SET feed_key=" + quote(feed.key) + " WHERE id=1;");
  }
}
const update =
  "UPDATE owner SET profile=" + quote(JSON.stringify(prefs)) + " WHERE id=1;";
if (Buffer.byteLength(update) > 99000)
  throw Error("Profile exceeds D1 SQL limit");
sql.push(update);
const assets = read(
  "SELECT count(*) n FROM bookmarks_bookmarkasset a JOIN bookmarks_bookmark b ON b.id=a.bookmark_id WHERE b.owner_id=?",
)[0].n;
source.close();
mkdirSync(".local", { recursive: true, mode: 0o700 });
writeFileSync(".local/import.sql", sql.join("\n"), { mode: 0o600, flag: "wx" });
console.log(
  `Prepared ${bookmarks.length} bookmarks, ${tags.length} tags, ${bundles.length} bundles and profile in .local/import.sql. Sharing and snapshot preferences preserved. ${assets} file assets excluded.`,
);
