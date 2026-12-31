// Runs the real login and password-change pages in Chromium against the Worker.
// Needs a Playwright Chromium. Set CHROME (and LD_LIBRARY_PATH if required);
// the test is skipped with a message when no browser can be started.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, normalize } from "node:path";
import { createServer } from "node:http";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { chromium } from "playwright";
import { passwordKey, verifier } from "../src/password.js";

// 127.0.0.1 is a secure context, so Web Crypto works without TLS.
let origin, server, mf, db, browser, skip;
before(async () => {
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME });
  } catch (e) {
    skip = "Chromium unavailable: " + e.message.split("\n")[0];
    return;
  }
  const { outputFiles } = await build({
    entryPoints: ["src/index.js"],
    bundle: true,
    write: false,
    format: "esm",
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      d1Databases: ["DB"],
      compatibilityDate: "2026-06-01",
      outboundService: () => new Response("", { status: 404 }),
    }),
  );
  db = await mf.getD1Database("DB");
  server = createServer((req, res) => serve(req, res).catch((e) => (res.writeHead(500), res.end(String(e)))));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  origin = "http://127.0.0.1:" + server.address().port;
  for (const file of readdirSync("migrations").sort())
    await db.exec(
      readFileSync("migrations/" + file, "utf8")
        .replace(/^--.*$/gm, "")
        .replace(/\n/g, " ")
        .replaceAll(";", ";\n"),
    );
  const salt = randomBytes(16).toString("hex");
  await db
    .prepare(
      "INSERT INTO owner(id,username,salt,verifier,feed_key) VALUES(1,'owner',?,?,?)",
    )
    .bind(salt, await verifier(await passwordKey("first password", salt)), "a".repeat(40))
    .run();
});
after(async () => {
  server?.close();
  await browser?.close();
  await mf?.dispose();
});

// Serve built static files from dist/ and everything else from the Worker.
async function serve(req, res) {
  const url = new URL(req.url, origin);
  const file = normalize(join("dist", url.pathname));
  if (url.pathname.startsWith("/static/") && file.startsWith("dist/") && existsSync(file)) {
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream";
    res.writeHead(200, { "content-type": type });
    return res.end(readFileSync(file));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const answer = await mf.dispatchFetch(url.href, {
    method: req.method,
    headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
    body: chunks.length ? Buffer.concat(chunks) : undefined,
    redirect: "manual",
  });
  const headers = {};
  answer.headers.forEach((v, k) => (headers[k] = k === "set-cookie" ? answer.headers.getSetCookie() : v));
  res.writeHead(answer.status, headers);
  res.end(Buffer.from(await answer.arrayBuffer()));
}
async function newPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const posts = [];
  page.on("request", (r) => r.method() === "POST" && posts.push(new URLSearchParams(r.postData() || "")));
  if (process.env.DEBUG_BROWSER) {
    page.on("requestfailed", (r) => console.log("FAILED", r.method(), r.url(), r.failure()?.errorText));
    page.on("response", (r) => console.log("RESPONSE", r.status(), r.url(), r.headers().location || ""));
  }
  return { page, posts };
}
async function login(page, password) {
  await page.goto(origin + "/login/");
  await page.fill("#id_username", "owner");
  await page.fill("#id_password", password);
  await page.click('input[type="submit"]');
}

test("login form derives the key in the browser and never posts the password", async (t) => {
  if (skip) return t.skip(skip);
  const { page, posts } = await newPage();
  await login(page, "first password");
  await page.waitForURL(/\/bookmarks/);
  assert.equal(posts.length, 1);
  assert.ok(!posts[0].has("password"));
  assert.ok(![...posts[0].values()].includes("first password"));
  assert.match(posts[0].get("proof"), /^[0-9a-f]{64}$/);
  await page.context().close();
});

test("password change form checks input, then changes the password", async (t) => {
  if (skip) return t.skip(skip);
  const { page, posts } = await newPage();
  await login(page, "first password");
  await page.waitForURL(/\/bookmarks/);
  await page.goto(origin + "/change-password/");
  await page.fill("#id_old_password", "first password");
  await page.fill("#id_new_password1", "second password");
  await page.fill("#id_new_password2", "different words");
  posts.length = 0;
  await page.click('input[type="submit"]');
  assert.equal(await page.$eval("#id_new_password2", (e) => e.validationMessage !== ""), true);
  assert.equal(posts.length, 0);
  await page.fill("#id_new_password2", "second password");
  await page.click('input[type="submit"]');
  await page.waitForURL(/password-change-done/);
  assert.ok(!["old_password", "new_password1", "new_password2"].some((k) => posts.at(-1).has(k)));
  await page.context().close();

  const fresh = await newPage();
  const refused = fresh.page.waitForResponse((r) => r.request().method() === "POST");
  await login(fresh.page, "first password");
  assert.equal((await refused).status(), 422);
  await fresh.page.getByText("didn't match").waitFor();
  await login(fresh.page, "second password");
  await fresh.page.waitForURL(/\/bookmarks/);
  await fresh.page.context().close();
});

test("a page restored from the back/forward cache can be submitted again", async (t) => {
  if (skip) return t.skip(skip);
  const { page } = await newPage();
  await page.goto(origin + "/login/");
  // Stop the real submit so the form is left exactly as it is mid-navigation.
  await page.evaluate(() => (HTMLFormElement.prototype.submit = () => {}));
  await page.fill("#id_username", "owner");
  await page.fill("#id_password", "second password");
  await page.click('input[type="submit"]');
  await page.waitForFunction(() => document.querySelector("#id_password").disabled);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  const state = await page.evaluate(() => {
    const form = document.querySelector("form[data-password-salt]");
    return {
      busy: "busy" in form.dataset,
      disabled: form.querySelector("#id_password").disabled,
      derived: form.querySelectorAll("input[data-derived]").length,
    };
  });
  assert.deepEqual(state, { busy: false, disabled: false, derived: 0 });
  await page.context().close();
});
