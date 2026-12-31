import MarkdownIt from "markdown-it";
const md = new MarkdownIt({ breaks: true, linkify: true, html: false }).disable(
  "image",
);
export const markdown = (s) => md.render(s);
export const truth = (x) => (Array.isArray(x) ? x.length : !!x);
export const escape = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
class Markup {
  constructor(html) {
    this.html = html;
  }
}
export const trusted = (s) => new Markup(s);
export function value(input, filter = "") {
  if (input instanceof Markup) return input.html;
  let s = String(input ?? "");
  if (filter === "first_char") s = s[0];
  if (filter.startsWith("remaining_chars")) s = s.slice(1);
  if (filter === "urlencode") s = encodeURIComponent(s);
  if (filter.startsWith("default:") && !s)
    s = filter.slice(8).replaceAll("'", "");
  if (filter.startsWith("date:"))
    s = new Date(s).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  if (filter === "filesizeformat")
    s = input < 1024 ? input + " bytes" : (input / 1024).toFixed(1) + " KB";
  return escape(s);
}
export function route(key, id) {
  const path = key.replace("linkding:", "");
  const special = {
    root: "/",
    manifest: "/manifest.json",
    opensearch: "/opensearch.xml",
    "api-root": "/api/",
    login: "/login/",
    logout: "/logout/",
    change_password: "/change-password/",
    "assets.view": "/assets/" + id,
    "assets.read": "/assets/" + id + "/read",
    "settings.integrations.create_api_token":
      "/settings/integrations/create-api-token",
    "settings.integrations.delete_api_token":
      "/settings/integrations/delete-api-token",
  };
  return (
    special[path] ||
    "/" +
      path
        .replace(".index", "")
        .replace(".edit", "/" + id + "/edit")
        .replaceAll(".", "/")
  );
}
export const choices = {
  theme: { auto: "Auto", light: "Light", dark: "Dark" },
  bookmark_date_display: {
    relative: "Relative",
    absolute: "Absolute",
    hidden: "Hidden",
  },
  bookmark_description_display: { inline: "Inline", separate: "Separate" },
  bookmark_link_target: { _blank: "New page", _self: "Same page" },
  tag_grouping: { alphabetical: "Alphabetical", disabled: "Disabled" },
  tag_search: { strict: "Strict", lax: "Lax" },
  web_archive_integration: { disabled: "Disabled", enabled: "Enabled" },
  filter_unread: { off: "All", yes: "Unread", no: "Read" },
  filter_shared: { off: "All", yes: "Shared", no: "Unshared" },
  sort: {
    added_asc: "Added ↑",
    added_desc: "Added ↓",
    modified_asc: "Modified ↑",
    modified_desc: "Modified ↓",
    title_asc: "Title ↑",
    title_desc: "Title ↓",
  },
};
export const defaults = {
  theme: "auto",
  bookmark_date_display: "relative",
  bookmark_description_display: "inline",
  bookmark_description_max_lines: 1,
  bookmark_link_target: "_blank",
  web_archive_integration: "disabled",
  tag_search: "strict",
  tag_grouping: "alphabetical",
  enable_automatic_html_snapshots: false,
  enable_sharing: false,
  enable_public_sharing: false,
  enable_favicons: false,
  enable_preview_images: false,
  display_url: false,
  display_view_bookmark_action: true,
  display_edit_bookmark_action: true,
  display_archive_bookmark_action: true,
  display_remove_bookmark_action: true,
  permanent_notes: false,
  custom_css: "",
  auto_tagging_rules: "",
  search_preferences: {},
  default_mark_unread: false,
  default_mark_shared: false,
  items_per_page: 30,
  sticky_pagination: false,
  collapse_side_panel: false,
  hide_bundles: false,
  legacy_search: false,
};
export function form(data = {}, errors = {}) {
  const fields = Object.fromEntries(
    [
      ...new Set([
        ...Object.keys(data),
        ...Object.keys(errors),
        "url",
        "title",
        "description",
        "tag_string",
        "unread",
        "shared",
        "notes",
        "name",
        "search",
        "target_tag",
        "merge_tags",
      ]),
    ].map((k) => [
      k,
      {
        value: data[k],
        id_for_label: "id_" + k,
        errors: errors[k]
          ? trusted(
              '<div class="form-input-hint is-error">' +
                escape(errors[k]) +
                "</div>",
            )
          : "",
      },
    ]),
  );
  return {
    ...fields,
    instance: data,
    has_notes: !!data.notes,
    errors: Object.keys(errors).length,
    is_auto_close: data.auto_close,
    auto_close: trusted(
      '<input type="hidden" name="auto_close" value="' +
        (data.auto_close ? "true" : "false") +
        '">',
    ),
  };
}
export function field(k, v, o) {
  const id = "id_" + k,
    help = o.has_help ? ` aria-describedby="${id}_help"` : "";
  const attrs = `id="${id}" name="${k}"${help}${o.autofocus ? " autofocus" : ""}`;
  const val = escape(v),
    cls = o.class || "";
  if (o.label)
    return `<div class="form-checkbox"><input type="checkbox" ${attrs}${v ? " checked" : ""}><i class="form-icon"></i><label for="${id}">${o.label}</label></div>`;
  if (choices[k])
    return `<select ${attrs} class="form-select ${cls}">${Object.entries(
      choices[k],
    )
      .map(
        ([key, label]) =>
          `<option value="${key}"${key === v ? " selected" : ""}>${label}</option>`,
      )
      .join("")}</select>`;
  if (o.rows)
    return `<textarea ${attrs} rows="${o.rows}" class="form-input ${cls}">${val}</textarea>`;
  if (
    [
      "tag_string",
      "target_tag",
      "merge_tags",
      "all_tags",
      "any_tags",
      "excluded_tags",
    ].includes(k)
  )
    return `<ld-tag-autocomplete input-id="${id}" input-name="${k}" input-value="${val}" input-aria-describedby="${id}_help"></ld-tag-autocomplete>`;
  const type = k.includes("password")
    ? "password"
    : typeof defaults[k] === "number"
      ? "number"
      : "text";
  return `<input ${attrs} type="${type}" class="form-input ${cls}" value="${val}" ${o.min ? 'min="' + o.min + '"' : ""} autocomplete="${k === "password" ? "current-password" : k === "username" ? "username" : "off"}">`;
}
export function paginate(q, count, size) {
  const current = Math.max(1, Number(q.page) || 1),
    n = Math.ceil(count / size);
  const link = (i) => "?" + new URLSearchParams({ ...q, page: i });
  const page_links = [];
  for (let i = 1; i <= n; i++) {
    if (i === 1 || i === n || Math.abs(i - current) <= 2)
      page_links.push({ number: i, link: link(i), active: i === current });
    else if (page_links.at(-1)) page_links.push(null);
  }
  return {
    page_links,
    prev_link: current > 1 ? link(current - 1) : "",
    next_link: current < n ? link(current + 1) : "",
    pagination_frame: "_top",
  };
}
