import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { parseBookmarks } from "../src/netscape.js";
const base = process.env.BASE || "http://127.0.0.1:8799";
const [username, password] = readFileSync(
  process.env.LOGIN || ".local/local.txt",
  "utf8",
)
  .trim()
  .split("\n");
const label = "ldtest" + Date.now();
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await browser.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => (console.log(e.stack), errors.push(e.message)));
page.on("response", (r) => {
  if (r.status() >= 400) console.error(r.status(), new URL(r.url()).pathname);
});
const url = "https://example.invalid/" + label;
const api = async (path, options = {}) => {
  const res = await page.request.fetch(base + "/api/" + path, {
    ...options,
    headers: { Origin: base, ...options.headers },
  });
  assert.ok(
    res.ok(),
    path +
      " " +
      res.status() +
      " " +
      (res.ok() ? "" : (await res.text()).slice(0, 150)),
  );
  return res.status() === 204 ? null : res.json();
};
const go = async (path) => page.goto(base + path);
const cleanIds = new Set();
let tokenId, bundleId;
try {
  await go("/login/");
  await page.fill("#id_username", username);
  await page.fill("#id_password", password);
  await page.click("input[type=submit]");
  await page.waitForURL("**/bookmarks");
  console.log("Login OK");
  await go("/settings/integrations");
  await page.getByText("Create API token", { exact: true }).click();
  await page.fill("#token-name", label);
  await page.getByRole("button", { name: "Create Token" }).click();
  const token = await page.inputValue("#new-token-key");
  tokenId = await page
    .locator("tr")
    .filter({ hasText: label })
    .locator("button")
    .getAttribute("value");
  assert.equal(token.length, 40);
  console.log("Token creation OK");
  if (process.env.EXTENSION) {
    const { LinkdingApi } = await import(
      process.env.EXTENSION + "/src/linkding.js"
    );
    const client = new LinkdingApi({ baseUrl: base, token });
    assert.ok(await client.testConnection());
    const saved = await client.saveBookmark({
      url: url + "/extension",
      title: label + " extension",
      tag_names: [label],
      unread: true,
    });
    cleanIds.add(saved.id);
    assert.equal((await client.getBookmark(saved.id)).url, saved.url);
    assert.ok((await client.getTags()).some((t) => t.name === label));
    assert.equal((await client.check(saved.url)).bookmark.id, saved.id);
    assert.equal((await client.search(label, {}))[0].id, saved.id);
    assert.ok((await client.getUserProfile()).version);
    await client.deleteBookmark(saved.id);
    cleanIds.delete(saved.id);
    console.log("Upstream extension API methods OK");
  }
  if (process.env.CHROME_EXTENSION) {
    const folder = process.env.CHROME_EXTENSION;
    const ctx = await chromium.launchPersistentContext("", {
      executablePath: process.env.CHROME_FULL,
      headless: true,
      args: [
        "--disable-extensions-except=" + folder,
        "--load-extension=" + folder,
      ],
    });
    try {
      const worker =
        ctx.serviceWorkers()[0] ||
        (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
      const ext = "chrome-extension://" + new URL(worker.url()).host;
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(10000);
      await tab.goto(ext + "/options/index.html");
      await tab.fill("#input-base-url", base);
      await tab.fill("#input-token", token);
      const response = tab.waitForResponse((r) =>
        r.url().startsWith(base + "/api/bookmarks/"),
      );
      await tab.getByRole("button", { name: "Save" }).click();
      assert.equal((await response).status(), 200);
      await tab.waitForTimeout(300);
      await tab.goto(ext + "/popup/index.html");
      await tab.fill("#input-url", url + "/chromium");
      await tab.fill("#input-title", label + " chromium");
      await tab.waitForTimeout(800);
      const posted = tab.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().startsWith(base + "/api/bookmarks/"),
      );
      await tab.getByRole("button", { name: "Save" }).click();
      const post = await posted;
      assert.equal(post.status(), 201);
      cleanIds.add((await post.json()).id);
      console.log("Chromium extension connection and popup save OK");
    } finally {
      await ctx.close();
    }
  }
  await go("/bookmarks/new");
  await page.fill("#id_url", url);
  await page.fill("#id_title", "Browser " + label);
  await page.fill("#id_tag_string", label);
  await page.fill("#id_description", "Fish & chips");
  await page.click("summary");
  await page.fill("#id_notes", "**Hello**");
  await page.locator("label[for=id_unread]").click();
  await page.click("input[value=Save]");
  await page.waitForURL("**/bookmarks");
  const item = page
    .locator(".bookmark-list > li")
    .filter({ hasText: "Browser " + label });
  await item.waitFor();
  const id = await item.getAttribute("data-bookmark-id");
  cleanIds.add(+id);
  await item.locator(".toggle-notes").click();
  await item.locator(".markdown strong").waitFor({ state: "visible" });
  await item.locator(".view-action").click();
  await page.locator("ld-details-modal").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForURL("**/bookmarks");
  await page.locator("ld-details-modal").waitFor({ state: "hidden" });
  await page.waitForLoadState("networkidle");
  await item.getByText("Edit", { exact: true }).click();
  await page.fill("#id_title", "Edited " + label);
  await page.click("input[value=Save]");
  await page
    .getByText("Edited " + label, { exact: true })
    .first()
    .waitFor();
  const b = await api("bookmarks/" + id + "/");
  assert.equal(b.unread, true);
  assert.deepEqual(b.tag_names, [label]);
  console.log("Browser create, details, notes and edit OK");
  await api("bookmarks/" + id + "/archive/", { method: "POST" });
  assert.equal(
    (
      await api(
        "bookmarks/archived/?q=" +
          encodeURIComponent("#" + label + " AND !unread"),
      )
    ).count,
    1,
  );
  await api("bookmarks/" + id + "/unarchive/", { method: "POST" });
  const bundle = await api("bundles/", {
    method: "POST",
    data: { name: label, all_tags: label },
  });
  bundleId = bundle.id;
  assert.equal((await api("bookmarks/?bundle=" + bundle.id)).count, 1);
  const asset = await api("bookmarks/" + id + "/assets/upload/", {
    method: "POST",
    multipart: {
      file: {
        name: "test.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("D1 test"),
      },
    },
  });
  const file = await page.request.get(
    base + "/api/bookmarks/" + id + "/assets/" + asset.id + "/download/",
  );
  assert.equal(await file.text(), "D1 test");
  console.log("Archive, search, bundle and D1 upload/download OK");
  await go("/settings/general");
  const dl = page.waitForEvent("download");
  await page.getByText("Download (.html)").click();
  const content = readFileSync(await (await dl).path(), "utf8");
  const parsed = parseBookmarks(content).find((x) => x.url === url);
  assert.equal(parsed.notes, b.notes);
  assert.equal(parsed.description, b.description);
  await api("bookmarks/" + id + "/", { method: "DELETE" });
  cleanIds.delete(+id);
  // Import only a synthetic record. Never re-import a user's export during a smoke test.
  const html = content
    .split("<DT>")
    .find((s) => s.startsWith('<A HREF="' + url + '"'));
  await page.setInputFiles("input[name=import_file]", {
    name: "test.html",
    mimeType: "text/html",
    buffer: Buffer.from("<DL><DT>" + html + "</DL>"),
  });
  await page.click("input[value=Upload]");
  await page.getByText("Imported 1 bookmarks.").waitFor();
  const recovered = (
    await api("bookmarks/check/?url=" + encodeURIComponent(url))
  ).bookmark;
  cleanIds.add(recovered.id);
  assert.equal(recovered.notes, b.notes);
  assert.equal(recovered.unread, true);
  console.log("HTML export, delete, import and recovery OK");
  await page.setViewportSize({ width: 390, height: 844 });
  await go("/bookmarks");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByRole("button", { name: "Navigation menu" }).click();
  await page.getByText("Archived bookmarks", { exact: true }).last().waitFor();
  assert.deepEqual(errors, []);
  console.log("Mobile menu OK");
} finally {
  try {
    const leftovers = await api("bookmarks/?q=" + label);
    for (const b of leftovers.results)
      if (b.url.startsWith(url)) cleanIds.add(b.id);
    for (const id of cleanIds)
      await api("bookmarks/" + id + "/", { method: "DELETE" });
    if (bundleId) await api("bundles/" + bundleId + "/", { method: "DELETE" });
    const tags = await api("tags/?limit=10000");
    for (const t of tags.results)
      if (t.name === label)
        await api("tags/" + t.id + "/", { method: "DELETE" });
    if (tokenId)
      await page.request.post(
        base + "/settings/integrations/delete-api-token",
        { headers: { Origin: base }, form: { token_id: tokenId } },
      );
    await page.request.post(base + "/logout/", { headers: { Origin: base } });
  } finally {
    await browser.close();
  }
}
