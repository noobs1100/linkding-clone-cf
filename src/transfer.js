import { parseBookmarks, exportRow, header } from "./netscape.js";
// Split large jobs across invocations to keep the free Worker CPU budget small.
function status(parent, text) {
  let output = parent.querySelector("output");
  if (!output) {
    output = document.createElement("output");
    output.className = "d-block mt-2";
    parent.append(output);
  }
  output.textContent = text;
}
document.addEventListener(
  "submit",
  async (event) => {
    const form = event.target;
    if (!form.matches('form[action="/settings/import"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    let done = 0,
      imported = 0;
    const skipped = [];
    try {
      const file = form.import_file.files[0];
      if (!file) throw Error("Choose a Linkding HTML export.");
      const data = parseBookmarks(
        await file.text(),
        form.map_private_flag.checked,
      );
      if (!data.length) throw Error("No bookmarks found.");
      while (done < data.length) {
        const chunk = data.slice(done, done + 20);
        status(form, `Importing ${done} of ${data.length}…`);
        const res = await fetch("/settings/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(chunk),
        });
        if (res.redirected)
          throw Error("Session expired. Log in and try again.");
        if (!res.ok) throw Error((await res.text()).slice(0, 300));
        const { count, failed } = await res.json();
        if (count + failed.length !== chunk.length)
          throw Error("Incomplete import.");
        imported += count;
        for (const { index, reason } of failed)
          skipped.push({
            record: done + index + 1,
            url: chunk[index].url,
            reason,
          });
        done += chunk.length;
      }
      status(form, `Imported ${imported} bookmarks.`);
      if (skipped.length) {
        const report = document.createElement("button");
        report.type = "button";
        report.className = "btn btn-link";
        report.textContent =
          "Download report for " + skipped.length + " skipped bookmarks";
        report.onclick = () => {
          const download = document.createElement("a");
          download.download = "skipped-bookmarks.json";
          download.href = URL.createObjectURL(
            new Blob([JSON.stringify(skipped, null, 2)], {
              type: "application/json",
            }),
          );
          download.click();
          setTimeout(() => URL.revokeObjectURL(download.href), 60000);
        };
        form.querySelector("output").append(" ", report);
      }
    } catch (e) {
      status(
        form,
        `Stopped after importing ${imported} bookmarks. ${e.message} You can retry the file safely.`,
      );
    } finally {
      button.disabled = false;
    }
  },
  true,
);
document.addEventListener(
  "click",
  async (event) => {
    const link = event.target.closest('a[href="/settings/export"]');
    if (!link) return;
    event.preventDefault();
    const section = link.parentElement;
    try {
      let after = 0,
        parts = [header],
        count = 0;
      for (;;) {
        const res = await fetch("/settings/export?after=" + after);
        if (!res.ok || res.redirected)
          throw Error("Could not read bookmarks. Check your session.");
        const page = await res.json();
        if (!page.length) break;
        parts.push(page.map(exportRow).join(""));
        count += page.length;
        after = page.at(-1).id;
        status(section, "Exporting " + count + "…");
      }
      parts.push("</DL><p>\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob(parts, { type: "text/html;charset=utf-8" }),
      );
      a.download = "bookmarks.html";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      status(section, "Exported " + count + " bookmarks.");
    } catch (e) {
      status(section, e.message);
    }
  },
  true,
);
