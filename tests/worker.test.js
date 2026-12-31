import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { parseBookmarks } from "../src/netscape.js";
import { webURL } from "../src/web.js";
const token = randomBytes(20).toString("hex");
const hash = (s) => createHash("sha256").update(s).digest("hex");
const origin = "https://test.invalid";
let mf, db, fetches = 0;
before(async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/index.js"],
    bundle: true,
    write: false,
    format: "esm",
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      outboundService(request) {
        fetches++;
        return new Response("<html><body>No image</body></html>", {headers: {"Content-Type":"text/html"}});
      },
      script: outputFiles[0].text,
      d1Databases: ["DB"],
      compatibilityDate: "2026-06-01",
    }),
  );
  db = await mf.getD1Database("DB");
  for (const file of readdirSync("migrations").sort()) await db.exec(
    readFileSync("migrations/" + file, "utf8").replace(/^--.*$/gm, "")
      .replace(/\n/g, " ")
      .replaceAll(";", ";\n"),
  );
  await db
    .prepare(
      "INSERT INTO owner(id,username,salt,verifier,feed_key) VALUES(1,'test','salt','verifier',?)",
    )
    .bind("a".repeat(48))
    .run();
  await db
    .prepare("INSERT INTO tokens(digest,name,created) VALUES(?,'test','2020')")
    .bind(hash(token))
    .run();
  await db
    .prepare("INSERT INTO sessions VALUES(?,unixepoch()+60)")
    .bind(hash("b".repeat(64)))
    .run();
});
after(async () => mf?.dispose());
const request = (path, opts) =>
  mf.dispatchFetch(origin + path, { redirect: "manual", ...opts });
const cookie = "ld_session=" + "b".repeat(64);
async function api(path, method = "GET", body, status = 200, scheme = "Token") {
  const res = await request("/api/" + path, {
    method,
    headers: {
      Authorization: scheme + " " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  assert.equal(res.status, status, path + ": " + text.slice(0, 200));
  return text && JSON.parse(text);
}
const post = async (path, body) => {
  const r = new Response(body);
  return request(path, {
    method: "POST",
    headers: { cookie, origin, "Content-Type": r.headers.get("Content-Type") },
    body: await r.arrayBuffer(),
  });
};
test("private by default, rejects wrong token and cross-site form posts", async () => {
  assert.equal((await request("/api/bookmarks/")).status, 401);
  assert.equal(
    (
      await request("/api/bookmarks/", {
        headers: { Authorization: "Token wrong", cookie },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request("/settings/update", {
        method: "POST",
        headers: { origin: "https://external.invalid", cookie },
      })
    ).status,
    403,
  );
  assert.equal((await request("/settings/export")).status, 303);
  assert.equal((await request("/api/bookmarks/shared/")).status, 200);
  assert.equal(
    (await api("user/profile/", "GET", undefined, 200, "Bearer")).theme,
    "auto",
  );
  for (const url of [
    "http://127.0.0.1/",
    "https://[::1]/",
    "file:///x",
    "http://localhost/",
    "http://a.local/",
    "http://foo.example:3000/",
  ])
    assert.equal(webURL(url), null);
});
test("upstream HTML round trip, sharing opt-in, dates, Unicode, archived and idempotence", async () => {
  const html = readFileSync("tests/fixtures/linkding-1.47.html", "utf8");
  assert.equal(parseBookmarks(html)[0].shared, false);
  const form = new FormData();
  form.set("import_file", new File([html], "bookmarks.html"));
  form.set("map_private_flag", "on");
  for (let i = 0; i < 2; i++)
    assert.equal((await post("/settings/import", form)).status, 303);
  const items = await api("bookmarks/archived/");
  assert.equal(items.count, 1);
  const b = items.results[0];
  assert.equal(b.title, "Tea & <Coffee>");
  assert.equal(b.notes, "**Hello** 📝");
  assert.equal(b.description, "First line\nSecond line");
  assert.equal(b.shared, true);
  assert.deepEqual(b.tag_names, ["India"]);
  assert.equal(b.date_added, "2020-01-01T01:02:03Z");
  assert.equal(
    (await (await request("/api/bookmarks/shared/")).json()).count,
    0,
  );
  const exported = await request("/settings/export", { headers: { cookie } });
  assert.deepEqual(
    parseBookmarks(await exported.text(), true),
    parseBookmarks(html, true),
  );
});
test("normalized URL, query grammar, flags, pagination and patch validation", async () => {
  const path = "bookmarks/?disable_scraping";
  const data = {
    url: "https://EXAMPLE.invalid/path/?z=2&a=1",
    title: "hello",
    tag_names: ["Red", "red", "Two words"],
    unread: true,
  };
  const b = await api(path, "POST", data, 201);
  assert.deepEqual(b.tag_names, ["Red", "Two-words"]);
  const same = await api(
    path,
    "POST",
    { ...data, url: "https://example.invalid/path?a=1&z=2" },
    201,
  );
  assert.equal(b.id, same.id);
  await api(path, "POST", { url: "https://example.invalid/2" }, 201);
  const page = await api("bookmarks/?limit=1");
  assert.equal(page.count, 2);
  assert.equal(new URL(page.next).searchParams.get("offset"), "1");
  const query = encodeURIComponent('(#red or #green) and !unread NOT "bye"');
  assert.equal((await api("bookmarks/?q=" + query)).count, 1);
  await api(
    "bookmarks/" + b.id + "/",
    "PATCH",
    { url: "https://example.invalid/2" },
    400,
  );
  await api(
    "bookmarks/" + b.id + "/",
    "PATCH",
    { url: "javascript:alert(1)" },
    400,
  );
  const updated = await api("bookmarks/" + b.id + "/", "PATCH", {
    notes: "<script>untrusted</script>",
  });
  assert.equal(updated.title, "hello");
  assert.deepEqual(updated.tag_names, b.tag_names);
  const doc = await (
    await request("/bookmarks?q=%23Red", { headers: { cookie } })
  ).text();
  assert.ok(doc.includes("&lt;script&gt;untrusted"));
  assert.ok(!doc.includes("<script>untrusted"));
  await api("bookmarks/" + b.id + "/archive/", "POST", undefined, 204);
  assert.equal((await api("bookmarks/archived/?unread=yes")).count, 2);
  await api("bookmarks/" + b.id + "/unarchive/", "POST", undefined, 204);
});
test("public sharing limited to flagged bookmarks and feed keys read only", async () => {
  const response = await post(
    "/settings/update",
    new URLSearchParams({
      enable_sharing: "on",
      enable_public_sharing: "on",
      theme: "dark",
    }),
  );
  assert.equal(response.status, 303);
  const data = await (await request("/api/bookmarks/shared/")).json();
  assert.equal(data.count, 1);
  assert.ok(data.results.every((b) => b.shared));
  const page = await (await request("/bookmarks/shared")).text();
  assert.ok(!page.includes("hello"));
  assert.equal((await request("/bookmarks/shared?details=2")).status, 404);
  assert.equal(
    (await request("/feeds/" + "a".repeat(48) + "/all")).status,
    200,
  );
  assert.equal(
    (await request("/feeds/" + "c".repeat(48) + "/all")).status,
    404,
  );
});
test("atomic bulk tag changes, saved filters, and detached file access", async () => {
  const body = new URLSearchParams({
    bulk_execute: "",
    bulk_action: "bulk_tag",
    bulk_select_across: "on",
    bulk_tag_string: "combined",
  });
  assert.equal((await post("/bookmarks/action", body)).status, 303);
  const bundle = await api(
    "bundles/",
    "POST",
    { name: "example", all_tags: "combined", excluded_tags: "red" },
    201,
  );
  const result = await api("bookmarks/?bundle=" + bundle.id);
  assert.equal(result.count, 1);
  const b = result.results[0];
  const file = new FormData();
  file.set(
    "file",
    new File(["<script>alert(1)</script>"], "file.html", { type: "text/html" }),
  );
  file.set("url", b.url);
  assert.equal((await post("/api/bookmarks/singlefile/", file)).status, 201);
  const asset = (await api("bookmarks/" + b.id + "/assets/")).results[0];
  const res = await request("/assets/" + asset.id, { headers: { cookie } });
  assert.match(res.headers.get("Content-Security-Policy"), /sandbox/);
  await api("bookmarks/" + b.id + "/", "DELETE", undefined, 204);
  assert.equal(
    (await request("/assets/" + asset.id, { headers: { cookie } })).status,
    404,
  );
});

test("health contract and mixed-validity import report", async () => {
  assert.deepEqual(await (await request("/health")).json(), {
    version: "1.47.0",
    status: "healthy",
  });
  const body = JSON.stringify([
    { url: "https://example.invalid/safe", title: "Keep me" },
    { url: "javascript:alert(1)" },
  ]);
  const response = await request("/settings/import", {
    method: "POST",
    headers: { cookie, origin, "Content-Type": "application/json" },
    body,
  });
  const { count, failed } = await response.json();
  assert.equal(count, 1);
  assert.equal(failed[0].index, 1);
  assert.equal((await api("bookmarks/?q=Keep")).count, 1);
});
test("Linkding sync dates, duplicate edits, and Wayback fallback", async () => {
  const url = "https://sync.example.org/item";
  const data = {url, date_added:"2023-01-01T00:00:00Z", date_modified:"2024-01-01T00:00:00.000123Z"};
  const b = await api("bookmarks/?disable_scraping","POST",data,201);
  assert.equal(b.date_added,data.date_added);
  assert.equal(b.date_modified,data.date_modified);
  assert.equal(b.web_archive_snapshot_url, "https://web.archive.org/web/20230101000000/"+url);
  const path="bookmarks/"+b.id+"/";
  const updated = await api(path,"PUT",{...data,date_added:"2022-01-01T00:00:00Z"});
  assert.equal(updated.date_added,"2022-01-01T00:00:00Z");
  assert.notEqual(updated.date_modified,data.date_modified);
  const duplicate=await api("bookmarks/?disable_scraping","POST",data,201);
  assert.equal(duplicate.date_added,updated.date_added);
  assert.notEqual(duplicate.date_modified,data.date_modified);
  await db.prepare("UPDATE bookmarks SET archive_url=? WHERE id=?").bind("https://archive.example.org/",b.id).run();
  assert.equal((await api(path)).web_archive_snapshot_url,"https://archive.example.org/");
  await api(path,"DELETE",undefined,204);
});
test("picture misses respect authorization, expire and invalidate on URL change",async()=>{
  const b=await api("bookmarks/?disable_scraping","POST",{url:"https://noimage.example.org/"},201);
  const path="/static/preview/"+b.id;
  const pic=()=>request(path,{headers:{cookie}});
  const before=fetches;
  assert.equal((await request(path)).status,404);
  assert.equal(fetches,before);
  const miss=await pic();
  assert.equal(miss.status,404);
  assert.match(miss.headers.get("Cache-Control"),/private, max-age=/);
  assert.equal((await pic()).status,404);
  assert.equal(fetches,before+1);
  await db.prepare("UPDATE picture_misses SET retry_after=0 WHERE bookmark=?").bind(b.id).run();
  await pic();
  assert.equal(fetches,before+2);
  await api("bookmarks/"+b.id+"/","PATCH",{url:"https://other.example.org/"});
  await pic();
  assert.equal(fetches,before+3);
  for(let i=0;i<2;i++) await request("/static/favicon/"+b.id,{headers:{cookie}});
  assert.equal(fetches,before+4);
  await api("bookmarks/"+b.id+"/","DELETE",undefined,204);
  assert.equal((await db.prepare("select count(*) n from picture_misses").first()).n,0);
});
test("revoked tokens and logged-out sessions cannot read the library", async () => {
  const tokenId = (
    await db.prepare("SELECT id FROM tokens WHERE name='test'").first()
  ).id;
  assert.equal(
    (
      await post(
        "/settings/integrations/delete-api-token",
        new URLSearchParams({ token_id: String(tokenId) }),
      )
    ).status,
    200,
  );
  await api("user/profile/", "GET", undefined, 401);
  assert.equal((await post("/logout/", new URLSearchParams())).status, 303);
  assert.equal(
    (await request("/api/bookmarks/", { headers: { cookie } })).status,
    401,
  );
});

test("legacy feed URLs and microsecond sync boundaries", async () => {
  await db.prepare("UPDATE owner SET feed_key=?").bind("f".repeat(40)).run();
  assert.equal(
    (await request("/feeds/" + "f".repeat(40) + "/all")).status,
    200,
  );
  assert.equal(
    (await request("/feeds/" + "f".repeat(48) + "/all")).status,
    404,
  );
  const { timestamp } = await import("../src/common.js");
  assert.equal(
    timestamp("2025-08-01T03:00:00.123456+03:00"),
    "2025-08-01T00:00:00.123456Z",
  );
  assert.equal(
    timestamp("2025-08-01T00:00:00.1Z"),
    "2025-08-01T00:00:00.100000Z",
  );
});
test("browser-derived keys, change password, invalidate sessions, reject stored verifier as credential",async()=>{
  const {passwordKey,verifier}=await import("../src/password.js");
  const salt=randomBytes(16).toString("hex"), newSalt=randomBytes(16).toString("hex");
  const key=await passwordKey("original phrase",salt);
  const next=await passwordKey("different password",newSalt);
  const stored=await verifier(key);
  await db.prepare("UPDATE owner SET salt=?, verifier=?").bind(salt,stored).run();
  const login=(proof)=>post("/login/",new URLSearchParams({username:"test",proof}));
  assert.equal((await login(stored.slice(3))).status,422);
  assert.equal((await login("")).status,422);
  const session=await login(key);
  assert.equal(session.status,303);
  const cookie=session.headers.get("set-cookie").split(";")[0];
  const change=(old)=>request("/change-password/",{method:"POST",headers:{cookie,origin},body:new URLSearchParams({proof:old,new_proof:next,new_salt:newSalt})});
  assert.equal((await change(next)).status,422);
  assert.equal((await change(key)).status,303);
  assert.equal((await request("/api/bookmarks/",{headers:{cookie}})).status,401);
  assert.equal((await login(key)).status,422);
  assert.equal((await login(next)).status,303);
});
test("login rate limit holds under parallel attempts and resets on success",async()=>{
  const {passwordKey,verifier}=await import("../src/password.js");
  const salt=randomBytes(16).toString("hex"), key=await passwordKey("rate phrase",salt);
  await db.prepare("UPDATE owner SET salt=?, verifier=?").bind(salt,await verifier(key)).run();
  const attempt=(ip,proof)=>request("/login/",{method:"POST",headers:{origin,"cf-connecting-ip":ip},body:new URLSearchParams({username:"test",proof})});
  const burst=await Promise.all(Array.from({length:15},()=>attempt("203.0.113.7","0".repeat(64))));
  const statuses=burst.map((r)=>r.status);
  assert.equal(statuses.filter((s)=>s===422).length,10);
  assert.equal(statuses.filter((s)=>s===429).length,5);
  assert.equal((await attempt("203.0.113.7",key)).status,429);
  assert.equal((await attempt("203.0.113.8","0".repeat(64))).status,422);
  assert.equal((await attempt("203.0.113.8",key)).status,303);
  assert.equal((await db.prepare("SELECT count(*) n FROM attempts WHERE failed>0 AND expires>unixepoch() AND ip=?").bind(hash("203.0.113.8")).first()).n,0);
});
test("old-format verifier: login and password change with the original form fields",async()=>{
  const {passwordKey}=await import("../src/password.js");
  const salt=randomBytes(16).toString("hex");
  await db.prepare("UPDATE owner SET salt=?, verifier=?").bind(salt,await passwordKey("legacy password",salt,100000)).run();
  const page=await (await request("/login/")).text();
  assert.ok(!page.includes("data-password-salt"));
  const login=(password)=>post("/login/",new URLSearchParams({username:"test",password}));
  assert.equal((await login("wrong password")).status,422);
  const session=await login("legacy password");
  assert.equal(session.status,303);
  const cookie=session.headers.get("set-cookie").split(";")[0];
  const change=(fields)=>request("/change-password/",{method:"POST",headers:{cookie,origin},body:new URLSearchParams(fields)});
  assert.equal((await change({old_password:"legacy password",new_password1:"short",new_password2:"short"})).status,422);
  assert.equal((await change({old_password:"legacy password",new_password1:"a new legacy pass",new_password2:"a new legacy pass"})).status,303);
  assert.equal((await login("legacy password")).status,422);
  assert.equal((await login("a new legacy pass")).status,303);
});
test("a password change that loses a race is refused with 409 and changes nothing",async()=>{
  const {passwordKey,verifier}=await import("../src/password.js");
  const salt=randomBytes(16).toString("hex"), key=await passwordKey("race phrase",salt);
  await db.prepare("UPDATE owner SET salt=?, verifier=?").bind(salt,await verifier(key)).run();
  const session=await post("/login/",new URLSearchParams({username:"test",proof:key}));
  const cookie=session.headers.get("set-cookie").split(";")[0];
  // Simulate another request committing a new password after this one read the owner row.
  const winner=await verifier("f".repeat(64));
  await db.exec(`CREATE TRIGGER race AFTER INSERT ON attempts BEGIN UPDATE owner SET verifier='${winner}'; END;`);
  try{
    const newSalt=randomBytes(16).toString("hex");
    const res=await request("/change-password/",{method:"POST",headers:{cookie,origin,"cf-connecting-ip":"198.51.100.9"},
      body:new URLSearchParams({proof:key,new_salt:newSalt,new_proof:await passwordKey("loser",newSalt)})});
    assert.equal(res.status,409);
    assert.match(await res.text(),/just changed/);
  }finally{ await db.exec("DROP TRIGGER race;"); }
  const owner=await db.prepare("SELECT salt,verifier FROM owner").first();
  assert.deepEqual(owner,{salt,verifier:winner});
});
