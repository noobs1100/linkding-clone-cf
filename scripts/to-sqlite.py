"""Build a separate, private Linkding data directory from a trusted D1 SQL export."""
import argparse
import hashlib
import json
import os
import shutil
import sys
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlparse, urlunparse


def check(db):
    if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or db.execute(
        "PRAGMA foreign_key_check"
    ).fetchone():
        raise ValueError("Database integrity check failed")


def date(value):
    return datetime.fromisoformat(value).astimezone(timezone.utc).replace(tzinfo=None).isoformat(" ")


def normalize(url):
    # Match Linkding's Python URL normalization on new and edited rows.
    p = urlparse(url)
    host = (p.hostname or "").lower()
    if p.port:
        host += f":{p.port}"
    if p.username:
        host = p.netloc.rsplit("@", 1)[0] + "@" + host
    query = urlencode(sorted(parse_qsl(p.query, keep_blank_values=True)), quote_via=quote)
    return urlunparse(p._replace(netloc=host, path=p.path.rstrip("/"), query=query))


def restore(db, d1, folder, keys, data):
    owner = d1.execute("SELECT * FROM owner").fetchone()
    users = db.execute("SELECT id,username FROM auth_user").fetchall()
    if len(users) != 1 or users[0]["username"] != owner["username"]:
        raise ValueError("Use a matching single-owner Linkding backup")
    uid = users[0]["id"]
    tokens = {r["key"] for r in db.execute("SELECT key FROM bookmarks_apitoken")}
    if keys:
        tokens.update(keys.read_text().splitlines())
    by_digest = {hashlib.sha256(k.encode()).hexdigest(): k for k in tokens}
    # Original snapshots and uploads never went to D1. Remember them before clearing,
    # and keep those whose bookmark still exists with the same URL.
    original_assets = db.execute(
        "SELECT a.*, b.url AS bookmark_url FROM bookmarks_bookmarkasset a "
        "JOIN bookmarks_bookmark b ON b.id=a.bookmark_id ORDER BY a.id").fetchall()
    # Work exclusively on a new copy. Never reuse old sessions or revoked keys.
    db.execute("DELETE FROM django_session")
    db.execute("UPDATE bookmarks_bookmark SET latest_snapshot_id=NULL")
    for table in ("bookmark_tags", "bookmarkasset", "bookmark", "tag", "bookmarkbundle", "apitoken"):
        db.execute("DELETE FROM bookmarks_" + table)

    def insert(table, **fields):
        table = "bookmarks_" + table
        names = ",".join('"' + k + '"' for k in fields)
        placeholders = ",".join("?" for _ in fields)
        db.execute(f"INSERT INTO {table} ({names}) VALUES ({placeholders})", tuple(fields.values()))

    for t in d1.execute("SELECT * FROM tokens"):
        key = by_digest.get(t["digest"])
        if not key:
            raise ValueError(f"Missing original key for token {t['id']}. Supply --keys or revoke before export.")
        insert("apitoken", id=t["id"], key=key, user_id=uid, name=t["name"], created=date(t["created"]))
    db.execute("INSERT INTO bookmarks_feedtoken(key,created,user_id) VALUES(?,CURRENT_TIMESTAMP,?) "
               "ON CONFLICT(user_id) DO UPDATE SET key=excluded.key", (owner["feed_key"], uid))
    profile = json.loads(owner["profile"])
    for col in db.execute("PRAGMA table_info(bookmarks_userprofile)"):
        key = col["name"]
        if key in profile and key not in ("id", "user_id"):
            value = profile[key]
            if isinstance(value, (dict, list)):
                value = json.dumps(value)
            db.execute(f'UPDATE bookmarks_userprofile SET "{key}"=? WHERE user_id=?', (value, uid))
    if any(c["name"] == "custom_css_hash" for c in db.execute("PRAGMA table_info(bookmarks_userprofile)")):
        # Django recomputes this in UserProfile.save(); keep it in step with edited CSS.
        css = profile.get("custom_css") or ""
        db.execute("UPDATE bookmarks_userprofile SET custom_css_hash=? WHERE user_id=?",
                   (hashlib.md5(css.encode()).hexdigest() if css else "", uid))

    legacy = {}
    if d1.execute("SELECT 1 FROM sqlite_master WHERE name='bookmark_legacy'").fetchone():
        legacy = {row["bookmark"]: dict(row) for row in d1.execute("SELECT * FROM bookmark_legacy")}
    for b in d1.execute("SELECT * FROM bookmarks"):
        old = legacy.get(b["id"], {})
        if old.get("original_url") != b["url"]:
            old = {}
        insert("bookmark", owner_id=uid, id=b["id"], url=b["url"], title=b["title"],
               url_normalized=old.get("url_normalized") or normalize(b["url"]),
               description=b["description"], notes=b["notes"], is_archived=b["is_archived"],
               unread=b["unread"], shared=b["shared"], date_added=date(b["date_added"]),
               date_modified=date(b["date_modified"]), web_archive_snapshot_url=b["archive_url"] or "",
               website_title=old.get("website_title"), website_description=old.get("website_description"),
               date_accessed=old.get("date_accessed"), favicon_file=old.get("favicon_file") or "",
               preview_image_file=old.get("preview_image_file") or "")
    for t in d1.execute("SELECT * FROM tags"):
        insert("tag", id=t["id"], name=t["name"], date_added=date(t["date_added"]), owner_id=uid)
    for row in d1.execute("SELECT * FROM bookmark_tags"):
        insert("bookmark_tags", bookmark_id=row["bookmark"], tag_id=row["tag"])
    columns = {r["name"] for r in db.execute("PRAGMA table_info(bookmarks_bookmarkbundle)")}
    for row in d1.execute("SELECT * FROM bundles"):
        fields = dict(row)
        for field in ("filter_shared", "filter_unread"):
            if field not in columns and fields.pop(field) != "off":
                raise ValueError("Bundle filters require a Linkding 1.47 template")
        for key in ("date_created", "date_modified"):
            fields[key] = date(fields[key])
        insert("bookmarkbundle", owner_id=uid, **fields)
    assets = folder / "assets"
    assets.mkdir()
    urls = {r["id"]: r["url"] for r in d1.execute("SELECT id,url FROM bookmarks")}
    missing = []
    for a in original_assets:
        if urls.get(a["bookmark_id"]) != a["bookmark_url"]:
            continue  # Bookmark deleted or pointed at another page on the Worker.
        source_file = data / "assets" / a["file"]
        if a["file"] and source_file.is_file():
            shutil.copy2(source_file, assets / a["file"])
        elif a["status"] == "complete":
            missing.append(a["file"])
        row = dict(a)
        del row["bookmark_url"]
        insert("bookmarkasset", **row)
    for a in d1.execute("SELECT * FROM assets ORDER BY id"):
        name = f"worker-{int(a['id'])}.bin"
        if len(a["data"]) != a["file_size"]:
            raise ValueError("Asset size mismatch")
        (assets / name).write_bytes(a["data"])
        # Let SQLite pick the ID so Worker uploads never collide with original assets.
        insert("bookmarkasset", bookmark_id=a["bookmark"], file=name,
               date_created=date(a["date_created"]), file_size=a["file_size"], gzip=False,
               asset_type=a["asset_type"], content_type=a["content_type"],
               display_name=a["display_name"], status=a["status"])
    db.execute("""UPDATE bookmarks_bookmark SET latest_snapshot_id=(
        SELECT id FROM bookmarks_bookmarkasset a WHERE a.bookmark_id=bookmarks_bookmark.id
        AND a.asset_type='snapshot' AND a.status='complete'
        ORDER BY a.date_created DESC, a.id DESC LIMIT 1)""")
    return missing

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Consistent original Django SQLite backup")
    parser.add_argument("export", type=Path, help="Trusted full Wrangler SQL export")
    parser.add_argument("output", type=Path, help="New directory. Must not exist.")
    parser.add_argument("--data", type=Path,
                        help="Original Linkding data folder (default: the folder holding SOURCE)")
    parser.add_argument("--keys", type=Path, help="Additional Worker API keys, one per line")
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        parser.error("Python 3.11 or newer is required")
    os.umask(0o077)
    if args.output.exists():
        parser.error("Destination already exists")
    d1 = sqlite3.connect(":memory:")
    d1.row_factory = sqlite3.Row
    d1.executescript(args.export.read_text())
    check(d1)
    data = (args.data or args.source.resolve().parent).resolve()
    scratch = Path(tempfile.mkdtemp(dir=args.output.parent))
    try:
        original = sqlite3.connect(args.source.resolve().as_uri() + "?mode=ro", uri=True)
        db = sqlite3.connect(scratch / "db.sqlite3")
        db.row_factory = sqlite3.Row
        original.backup(db)
        original.close()
        db.execute("PRAGMA journal_mode=DELETE")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA secure_delete=ON")
        with db:
            missing = restore(db, d1, scratch, args.keys, data)
            check(db)
        db.close()
        # Files the Worker never changes: cached favicons, previews and the Django secret key.
        warnings = [f"Snapshot or upload file not found: {name}" for name in missing]
        for name in ("favicons", "previews"):
            if (data / name).is_dir():
                shutil.copytree(data / name, scratch / name)
            else:
                warnings.append(f"No {name}/ folder in {data}. Linkding will download them again.")
        if (data / "secretkey.txt").is_file():
            shutil.copy2(data / "secretkey.txt", scratch / "secretkey.txt")
        else:
            warnings.append(f"No secretkey.txt in {data}. Linkding will create a new one and sign you out.")
        scratch.rename(args.output)
    except BaseException:
        shutil.rmtree(scratch)
        raise
    for warning in warnings:
        print("Warning:", warning, file=sys.stderr)
    print(f"Restored and checked SQLite and assets into {args.output}. Login uses the original Django password.")


if __name__ == "__main__":
    main()
