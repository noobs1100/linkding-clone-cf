-- Keep obsolete Django columns separate from the API projection.
CREATE TABLE bookmark_legacy (
 bookmark INTEGER PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE,
 date_accessed TEXT, website_title TEXT, website_description TEXT,
 favicon_file TEXT, preview_image_file TEXT, url_normalized TEXT, original_url TEXT NOT NULL
);
CREATE TABLE picture_misses (
 bookmark INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, url TEXT NOT NULL, retry_after INTEGER NOT NULL,
 PRIMARY KEY(bookmark,kind)
) WITHOUT ROWID;
