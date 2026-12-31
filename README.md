<img src="upstream/static/logo.png" width="48" height="48" alt="">

# Linkding for Cloudflare

A single-owner port of [Linkding 1.47.0](https://github.com/sissbruecker/linkding/tree/33a9c58f57225a81d820ebd47bae653264fcbc59) running on a Cloudflare Worker, Workers Static Assets and one D1 database. All persistent application data, including uploads, lives in D1. There is no R2, KV, external database, VPS, browser rendering service or background server.

The Worker renders the original templates compiled to JavaScript at build time. It uses the upstream light and dark themes, icons, keyboard shortcuts, Turbo and Lit components. The backend implements the bookmark, tag, bundle, asset and profile APIs, cookie login, token management, private feeds and optional public sharing.

## Signing in

After a SQLite migration, use the username and password from the original installation. A fresh installation writes its first login to `.local/remote.txt` (see below). Changing the password in **Settings → General → Change password** invalidates existing browser sessions. API tokens have their own lifecycle. The browser derives the password key before sending it, so the login form needs JavaScript.

### Move bookmarks in either direction

1. Keep a backup of the original installation. Download the HTML export in **Settings → General → Export**.
2. In the destination, open **Settings → General → Import**, select that file, and press **Upload**. Select **Import public bookmarks as shared** to restore the sharing flags. The default import treats records as private. Public access requires both sharing options in the destination settings.
3. Keep the tab open during the transfer. The browser parses the HTML locally and sends groups of 20. A rejected record appears in a downloadable report. If the job stops, retry the same file. Matching normalized URLs update in place, including the tags and notes, so back up an existing destination first.
4. Compare active and archived counts and check a few notes, tags, and dates before switching clients. Use the same process in reverse to return to Linkding.

The Netscape format carries URLs, titles, descriptions, Linkding notes, tags, unread, shared and archive flags, and dates to the second. It uses reserved Linkding markers and falls back to the URL for an empty title. It excludes IDs, accounts, bundles, unassigned tags, assets and preferences. Browser export reads 100 rows per request. A server-side download is also available at `/settings/export`.

### Keep IDs and preferences from SQLite

This is an alternative to the initial HTML import. Start with an initialized but empty destination. The converter reads a **consistent SQLite backup** from Linkding 1.45 or 1.47 in read-only mode. For other schemas, use HTML or upgrade a separate copy with upstream Linkding first. For PostgreSQL use the HTML and API paths.

```sh
node scripts/from-sqlite.js /path/to/db.sqlite3 SOURCE_USERNAME
bun run wrangler d1 execute DB --remote --file .local/import.sql
```

The first command creates a private SQL file for review. The second writes to the configured destination. Do not accidentally target a different account. The SQL contains private URLs, notes and preferences. Remove the file securely after use. An initial constraint check rejects nonempty bookmark, tag, bundle or token tables. The destination login stays unchanged. Add `--feed` to preserve the source private feed key, which makes the generated SQL file a live credential. The converter preserves bookmark, bundle and tag IDs, timestamps to microseconds, assignments, saved searches and supported profile fields. It keeps the source sharing, snapshot and page-size preferences, and warns when public sharing is on. Columns that 1.47 no longer uses are kept in `bookmark_legacy` for rollback. It reports excluded asset counts. Conflicting normalized URLs or tags and oversized SQL statements stop conversion.

Add `--tokens` to the **converter** command only if existing clients should keep their API credentials. It converts source keys to token digests. Anyone with an old key can then access the new account. Otherwise, create fresh keys under **Settings → Integrations → Create API token**. Use the origin, for example `https://links.example.com`, as the server URL without `/api`. The API supports both `Authorization: Token …` and `Authorization: Bearer …`.

### Copy extras between two running installations

After importing bookmarks, set `SOURCE_URL`, `TARGET_URL`, `SOURCE_TOKEN` and `TARGET_TOKEN` in your local environment. Use separate temporary API tokens and avoid putting secrets on the command line. Run the tool locally. Swap source and target to copy back.

```sh
node scripts/copy-extras.js --files
node scripts/copy-extras.js --files --apply
```

The first command previews the copy. The second adds missing tags, bundles and files. Omit `--files` to skip assets. This can make many requests, including one listing per source bookmark plus downloads to compare file contents. It matches bookmarks by normalized URL and deduplicates identical file bytes per bookmark. It sends HTML snapshots through the SingleFile endpoint and copies other files as uploads. File IDs, creation dates and original compression can change. Incomplete, empty or oversized assets and missing destination bookmarks are reported with exit code 2. Neither command deletes source records. Revoke temporary tokens after checking the result.

## Configuration and deployment

[wrangler.jsonc](wrangler.jsonc) is a template. Copy it to `wrangler.local.jsonc`, which git ignores, and set your own Worker name, D1 database name and ID, and hostname. `bun run dev`, `bun run deploy` and `bun run wrangler …` use the local copy when it exists.

```json
"routes": [{ "pattern": "links.example.com", "custom_domain": true }]
```

Choose a hostname with no conflicting DNS records unless you intend to replace the existing origin. Keep the workers.dev address enabled until custom-domain login, assets and extension access work, then set `workers_dev` to `false` and redeploy. Point clients at the new origin, refresh bookmarklets and update feed URLs. [Cloudflare custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) explains DNS and certificate handling.

### Rolling back to Linkding

`scripts/to-sqlite.py` builds a new Linkding data folder from the original SQLite backup and a full D1 export, including changes made after the move. It keeps original snapshots, favicons, previews and the secret key, and adds files uploaded to the Worker. It needs Python 3.11 or later.

```sh
bun run wrangler d1 export DB --remote --output .local/backup.sql
python3 scripts/to-sqlite.py /path/to/data/db.sqlite3 .local/backup.sql /path/to/new-data
```

Use `--data` when the backup is not inside its original data folder, and `--keys` with a file of API keys created on the Worker so they keep working. Pin the Linkding image to the version you migrated from before starting it on the restored folder.

### Local development

Use Node 22.24 or later and Bun. Commands start in the project root.

```sh
bun install --frozen-lockfile
bun run wrangler d1 migrations apply DB --local
node scripts/init.js --local
bun run dev --port 8799
```

Open `http://127.0.0.1:8799` and use `.local/local.txt`. Run initialization once per fresh database. An optional `LD_USER` environment variable sets the initial username. Only a salted verifier goes into D1. No public sign-up or first-visitor initialization is exposed.

For a **new deployment**, authenticate Wrangler, create a database with `bunx wrangler d1 create YOUR_NAME`, and put its name and ID in `wrangler.local.jsonc`. Run `bun run wrangler d1 migrations apply DB --remote` and `node scripts/init.js --remote`, then `bun run deploy`. For subsequent releases back up first, apply new migrations, run the tests and deploy. Fresh installations write the initial login to `.local/remote.txt` in the deployment checkout. Store the login securely and change it after setup. Never rerun initialization as an upgrade.

For a full D1 backup use `bun run wrangler d1 export DB --remote --output .local/backup.sql`. Treat the backup as sensitive, including the owner verifier, feed key and file contents. Keep an independent copy and confirm a restore in a separate, empty database before relying on it.

## Verification

- `bun run test` bundles the Worker and runs isolated Miniflare tests with real D1 SQL and an upstream-generated HTML fixture. It covers authorization, cross-origin forms, URL normalization, archive state, filters, bulk tagging, pagination, duplicate handling, HTML round trips, private and public sharing, assets and deletion.
- With the local Worker running, install Chromium with `bunx playwright install chromium` and run `node tests/e2e.js`. Set `CHROME` if using an existing Chromium executable. The test creates temporary data, downloads an export, reimports only its own synthetic bookmark and removes the test records on success. Run against an empty test instance with default settings. `BASE` and `LOGIN` select a different deployment and local credential file.
- Set `EXTENSION` to an absolute upstream extension checkout to exercise its API client. Set `CHROME_EXTENSION` to an absolute built checkout of its `chrome` branch and `CHROME_FULL` to a full Chromium binary to exercise the real extension options page and popup.
- Manual checks during the port included Django → Worker → Django HTML import, local SQLite conversion, copying a bundle and two files with duplicate detection, settings, tag creation, reader mode, and Chromium screenshot comparisons with the reference app. Live checks used the Chrome extension 1.15.1, its shared JavaScript API client, aiolinkding and linkding-cli. No blanket claim is made for every client or future upstream version.

## Limits and differences

- This deployment has one owner. It omits Django admin, multi-account collaboration, OIDC and reverse-proxy sign-in. Feed keys can be rotated in Integrations. Settings and upload help reflect the deployment. Some validation, search edge cases, context menus, partial page updates and metadata behavior differ from Django.
- Automatic snapshots are off by default. Enabling them saves fetched page HTML without a headless browser. SingleFile uploads can provide self-contained pages. Inline snapshots run in a restrictive sandbox. Files are limited to **1,500,000 bytes each**. Uploads and snapshots consume database storage. The free database limit is [500 MB per database](https://developers.cloudflare.com/d1/platform/limits/). Check remaining space before importing files.
- Metadata, icons and preview images are fetched from public websites on demand. Some sites block Workers or require JavaScript. Enabling the optional Internet Archive integration sends newly saved URLs to that external service. It is off by default. It does not guarantee successful archiving.
- The free tier has [100,000 Worker requests daily and 10 ms CPU per HTTP request](https://developers.cloudflare.com/workers/platform/limits/), plus [5 million D1 rows read and 100,000 rows written daily](https://developers.cloudflare.com/d1/platform/pricing/). Account usage is shared with other projects. Index updates count towards writes. Broad searches, big imports and large files can hit limits. The app caps most API pages at 1,000 items and tags at 10,000. Keep the bookmarks-per-page setting modest; very large pages can exceed the CPU limit. Follow API pagination links. These limits do not guarantee that an arbitrary collection fits.
- The UI source is adapted from the pinned [MIT-licensed Linkding release](upstream/LICENSE.txt). Keep that notice. To sync upstream, review the template and client changes under `upstream/`, update the build-time template compiler and Worker contexts together, then repeat the API, screenshot and migration checks. Do not edit generated files in `dist/` or `src/templates.generated.js`.

## License

MIT. See [LICENSE](LICENSE). The UI under `upstream/` comes from Linkding and keeps its own MIT notice in [upstream/LICENSE.txt](upstream/LICENSE.txt).
