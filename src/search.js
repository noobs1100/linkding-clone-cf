import { splitTags, json } from "./common.js";
const syntax = () => {
  throw json({ detail: "Invalid search query." }, 400);
};
// User strings never become SQL. The parser emits fixed predicates and bindings.
export function filter(c, mode, q, bundle) {
  const args = [],
    where = [];
  const bind = (v) => {
    args.push(v);
    return "?";
  };
  const tag = (t) =>
    `EXISTS(SELECT 1 FROM bookmark_tags bt JOIN tags t ON bt.tag=t.id WHERE bt.bookmark=b.id AND t.slug=${bind(t.toLowerCase())})`;
  function parse(query) {
    const words =
      query.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()]|[^\s()]+/g) || [];
    for (let i = 0; i < words.length; i++) {
      if (c.profile.legacy_search)
        words[i] =
          words[i].startsWith("#") || words[i].startsWith("!")
            ? words[i]
            : JSON.stringify(words[i].replace(/^["']|["']$/g, ""));
      else if (/^(and|or|not)$/i.test(words[i]))
        words[i] = words[i].toUpperCase();
    }
    if (words.length > 70) syntax();
    let i = 0;
    function atom() {
      const word = words[i++];
      if (!word || ["AND", "OR", ")"].includes(word)) syntax();
      if (word === "NOT") return "(NOT " + atom() + ")";
      if (word === "(") {
        const group = or();
        if (words[i++] !== ")") syntax();
        return "(" + group + ")";
      }
      if (word[0] === "#") return tag(word.slice(1));
      if (word[0] === "!")
        return word.toLowerCase() === "!unread"
          ? "b.unread=1"
          : word.toLowerCase() === "!untagged"
            ? "NOT EXISTS(SELECT 1 FROM bookmark_tags WHERE bookmark=b.id)"
            : "1";
      const text = word
        .replace(/^(['"])(.*)\1$/, "$2")
        .replace(/\\(['"\\])/g, "$1");
      const term = `instr(lower(b.title||char(10)||b.description||char(10)||b.notes||char(10)||b.url),lower(${bind(text)}))>0`;
      return c.profile.tag_search === "lax"
        ? "(" + term + " OR " + tag(text) + ")"
        : term;
    }
    function and() {
      let result = atom();
      while (i < words.length && !["OR", ")"].includes(words[i])) {
        if (words[i] === "AND") i++;
        result += " AND " + atom();
      }
      return result;
    }
    function or() {
      let result = and();
      while (words[i] === "OR") {
        i++;
        result += " OR " + and();
      }
      return result;
    }
    const expr = or();
    if (i !== words.length) syntax();
    return "(" + expr + ")";
  }
  if (mode === "shared") {
    where.push(
      c.profile.enable_sharing &&
        (c.auth || c.profile.enable_public_sharing) &&
        (!q.user || q.user === c.owner.username)
        ? "b.shared=1"
        : "0",
    );
  } else if (mode !== "all")
    where.push("b.is_archived=" + (mode === "archived" ? 1 : 0));
  if (q.q?.trim()) where.push(parse(q.q));
  for (const field of ["modified", "added"]) {
    const date = q[field + "_since"];
    if (date && Number.isFinite(Date.parse(date)))
      where.push("b.date_" + field + ">" + bind(new Date(date).toISOString()));
  }
  for (const field of ["unread", "shared"])
    for (const state of [q[field], bundle?.["filter_" + field]]) {
      if (["yes", "no"].includes(state))
        where.push("b." + field + "=" + (state === "yes" ? 1 : 0));
    }
  if (bundle) {
    if (bundle.search?.trim()) where.push(parse(bundle.search));
    for (const [key, join, neg] of [
      ["any_tags", " OR ", ""],
      ["all_tags", " AND ", ""],
      ["excluded_tags", " OR ", "NOT "],
    ]) {
      const tags = splitTags(bundle[key]);
      if (tags.length) where.push(neg + "(" + tags.map(tag).join(join) + ")");
    }
  }
  if (args.length > 95) syntax();
  const order =
    new Map([
      ["added_asc", "date_added ASC,id ASC"],
      ["modified_asc", "date_modified ASC,id ASC"],
      ["modified_desc", "date_modified DESC,id DESC"],
      ["title_asc", "coalesce(nullif(title,''),url) COLLATE NOCASE ASC,id ASC"],
      [
        "title_desc",
        "coalesce(nullif(title,''),url) COLLATE NOCASE DESC,id DESC",
      ],
    ]).get(q.sort) || "date_added DESC,id DESC";
  return {
    sql: " FROM bookmarks b WHERE " + (where.join(" AND ") || "1"),
    args,
    order,
  };
}
