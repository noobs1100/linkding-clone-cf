CREATE TABLE owner (
 id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL,
 profile TEXT NOT NULL DEFAULT '{}', feed_key TEXT NOT NULL
);
CREATE TABLE sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, digest TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE attempts (ip TEXT PRIMARY KEY, failed INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE bookmarks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, normalized TEXT UNIQUE NOT NULL,
 title TEXT NOT NULL, description TEXT NOT NULL, notes TEXT NOT NULL, is_archived INTEGER NOT NULL,
 unread INTEGER NOT NULL, shared INTEGER NOT NULL, date_added TEXT NOT NULL, date_modified TEXT NOT NULL,
 preview TEXT, archive_url TEXT
);
CREATE INDEX by_date ON bookmarks(is_archived,date_added,id);
CREATE INDEX by_mod ON bookmarks(is_archived,date_modified,id);
CREATE INDEX by_share ON bookmarks(shared,date_added,id);
CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, date_added TEXT NOT NULL);
CREATE TABLE bookmark_tags (
 bookmark INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
 tag INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY(bookmark,tag)
) WITHOUT ROWID;
CREATE INDEX by_tag ON bookmark_tags(tag,bookmark);
CREATE TABLE bundles (
 id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,search TEXT NOT NULL,any_tags TEXT NOT NULL,
 all_tags TEXT NOT NULL,excluded_tags TEXT NOT NULL,filter_unread TEXT NOT NULL,filter_shared TEXT NOT NULL,
 "order" INTEGER NOT NULL, date_created TEXT NOT NULL,date_modified TEXT NOT NULL
);
CREATE TABLE assets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, bookmark INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
 date_created TEXT NOT NULL,file_size INTEGER NOT NULL,asset_type TEXT NOT NULL,content_type TEXT NOT NULL,
 display_name TEXT NOT NULL,status TEXT NOT NULL, data BLOB NOT NULL
);
CREATE INDEX by_bookmark ON assets(bookmark);
