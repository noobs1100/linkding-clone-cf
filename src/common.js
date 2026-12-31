// Django serializes six fractional digits. Keep them for incremental sync and
// use a fixed width so indexed comparisons on D1 text columns are chronological.
export function timestamp(value) {
  const iso = new Date(value).toISOString();
  const fraction =
    typeof value === "string" &&
    value.match(/\.(\d{1,6})(?:Z|[+-]\d{2}:?\d{2})?$/i);
  const digits = fraction ? fraction[1] : iso.slice(20, 23);
  return iso.slice(0, 20) + digits.padEnd(6, "0") + "Z";
}
export const now = () => timestamp(Date.now());
export const json = (body, status = 200) => Response.json(body, { status });
export const redirect = (path, headers = {}) =>
  new Response(null, { status: 303, headers: { Location: path, ...headers } });
export const missing = () => {
  throw json({ detail: "Not found." }, 404);
};
export const invalid = (key, reason) => {
  throw json({ [key]: [reason] }, 400);
};
export const required = (row) => row || missing();
export const noContent = () => new Response(null, { status: 204 });
export const rows = async (stmt) => (await stmt.all()).results;
export const safePath = (url, fallback = "/bookmarks") =>
  typeof url === "string" && /^\/(?!\/)/.test(url) && !/[\\\x00-\x1f]/.test(url)
    ? url
    : fallback;
export function method(c, ...allowed) {
  if (!allowed.includes(c.method))
    throw json({ detail: 'Method "' + c.method + '" not allowed.' }, 405);
}
export function clean(x, key, max = 200000) {
  if (typeof x !== "string") invalid(key, "Not a valid string.");
  if (x.length > max)
    invalid(key, "Ensure this field has no more than " + max + " characters.");
  return x.trim();
}
export function checkUrl(s) {
  if (
    typeof s !== "string" ||
    !s ||
    s.length > 2048 ||
    /\s/.test(s) ||
    !URL.canParse(s) ||
    !["https:", "http:", "ftp:", "ftps:"].includes(new URL(s).protocol)
  )
    invalid("url", "Enter a valid URL.");
  const host = new URL(s).hostname;
  if (
    !host ||
    (!host.includes(".") && !host.includes(":") && host !== "localhost")
  )
    invalid("url", "Enter a valid URL.");
  return s;
}
export function normalize(url) {
  const u = new URL(url);
  const params = [...u.searchParams].sort(([a, b], [x, y]) =>
    a === x ? (b < y ? -1 : b > y ? 1 : 0) : a < x ? -1 : 1,
  );
  u.search = new URLSearchParams(params).toString();
  return (
    u.href
      .slice(0, u.href.length - u.hash.length - u.search.length)
      .replace(/\/+$/, "") +
    u.search +
    u.hash
  );
}
export const splitTags = (s) =>
  String(s || "")
    .split(/[,\s]+/)
    .filter(Boolean);
export function tagName(s) {
  const name = clean(s, "name", 64).replaceAll(" ", "-");
  if (!name || /[,\s]/.test(name)) invalid("name", "Enter a tag name.");
  return name;
}
export function tagPairs(names) {
  if (!Array.isArray(names)) invalid("tag_names", "Expected a list of items.");
  const map = new Map();
  for (const s of names) {
    if (typeof s !== "string") invalid("tag_names", "Expected a string.");
    for (const part of s.split(",")) {
      if (!part.trim()) continue;
      const name = tagName(part);
      if (!map.has(name.toLowerCase())) map.set(name.toLowerCase(), name);
    }
  }
  return [...map];
}
export function autoTags(script, url) {
  if (!script || !URL.canParse(url)) return [];
  const u = new URL(url.toLowerCase()),
    tags = new Set();
  for (const line of script.toLowerCase().split("\n")) {
    const [pattern, ...names] = line
      .replace(/(^|\s)#.*/, "")
      .trim()
      .split(/\s+/);
    if (!names.length) continue;
    const p = URL.parse("https://" + pattern.replace(/^https?:\/\//, ""));
    if (
      p &&
      u.hostname.endsWith(p.hostname) &&
      u.pathname.startsWith(p.pathname) &&
      u.hash.startsWith(p.hash) &&
      [...p.searchParams].every(([k, v]) =>
        v ? u.searchParams.getAll(k).includes(v) : u.searchParams.has(k),
      )
    )
      names.forEach((t) => tags.add(t));
  }
  return [...tags];
}
