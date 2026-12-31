import { Parser } from "htmlparser2";
const archived = "linkding:bookmarks.archived";
function stamp(raw) {
  let n = Number(raw);
  if (!raw || !Number.isFinite(n)) return;
  while (Math.abs(n) > 99999999999) n /= 1000;
  return new Date(n * 1000).toISOString();
}
// Parse text only. No DOM nodes, scripts, images or other external requests.
export function parseBookmarks(html, share = false) {
  const data = [];
  let record, field;
  function finish() {
    if (!record) return;
    const [description, notes = ""] =
      record.description.split("[linkding-notes]");
    record.description = description.trim();
    record.notes = notes.split("[/linkding-notes]")[0];
    record.title = record.title.trim();
    data.push(record);
    record = null;
  }
  const parser = new Parser({
    onopentag(name, a) {
      if (name === "a") {
        finish();
        const tags = (a.tags || "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        record = {
          url: a.href,
          title: "",
          description: "",
          tag_names: tags.filter((t) => t !== archived),
          is_archived: tags.includes(archived),
          shared: share && a.private === "0",
          unread: a.toread === "1",
          date_added: stamp(a.add_date),
          date_modified: stamp(a.last_modified) || stamp(a.add_date),
        };
        field = "title";
      } else if (name === "dd") field = "description";
      else if (name === "dt") finish();
    },
    ontext(text) {
      if (record && field) record[field] += text;
    },
    onclosetag(name) {
      if (name === "a" || name === "dd") field = null;
      if (name === "dl") finish();
    },
  });
  parser.end(html);
  finish();
  return data;
}
export const header =
  '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n';
export function exportRow(b) {
  const esc = (s) =>
    s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const tags = [...b.tag_names];
  if (b.is_archived) tags.push(archived);
  const desc =
    esc(b.description) +
    (b.notes ? "[linkding-notes]" + esc(b.notes) + "[/linkding-notes]" : "");
  return (
    `<DT><A HREF="${esc(b.url)}" ADD_DATE="${Math.floor(Date.parse(b.date_added) / 1000)}" LAST_MODIFIED="${Math.floor(Date.parse(b.date_modified) / 1000)}" PRIVATE="${b.shared ? 0 : 1}" TOREAD="${b.unread ? 1 : 0}" TAGS="${esc(tags.join(","))}">${esc(b.title || b.url)}</A>\n` +
    (desc ? "<DD>" + desc + "\n" : "")
  );
}
