import { build } from "esbuild";
import {
  cpSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
rmSync("dist", { recursive: true, force: true });
cpSync("upstream/static", "dist/static", { recursive: true });
cpSync(
  "node_modules/dompurify/dist/purify.min.js",
  "dist/static/vendor/purify.min.js",
);
for (const theme of ["light", "dark"])
  await build({
    entryPoints: ["upstream/styles/theme-" + theme + ".css"],
    bundle: true,
    minify: true,
    external: ["*.svg"],
    outdir: "dist/static",
    target: ["chrome109", "firefox115", "safari16"],
  });
await build({
  entryPoints: {
    bundle: "upstream/frontend/index.js",
    transfer: "src/transfer.js",
    "password-form": "src/password-form.js",
  },
  bundle: true,
  minify: true,
  outdir: "dist/static",
});

// Compile the subset of Django template syntax used by the pinned Linkding UI.
// Only repository files are compiled. All dynamic values are escaped at runtime.
const root = "upstream/templates/";
const read = (p) => readFileSync(root + p, "utf8");
const json = JSON.stringify;
function ref(key) {
  if (/^['"\d]/.test(key)) return key;
  return "c." + key.replaceAll(".", "?.");
}
function condition(s) {
  return s
    .split(" or ")
    .map((group) =>
      group
        .split(" and ")
        .map((term) => {
          const neg = term.startsWith("not ");
          const [a, op, b] = term.replace(/^not /, "").split(" ");
          const expr =
            op === "in"
              ? `${ref(b)}?.includes(${ref(a)})`
              : op === "=="
                ? `${ref(a)}==${ref(b)}`
                : `truth(${ref(a)})`;
          return (neg ? "!" : "") + "(" + expr + ")";
        })
        .join("&&"),
    )
    .join("||");
}
function compile(file) {
  let source = read(file);
  if (source.includes("{% extends")) {
    const title = source.match(/with page_title="([^"]+)"/)?.[1];
    const blocks = Object.fromEntries(
      [...source.matchAll(/{% block (\w+) %}([\s\S]*?){% endblock %}/g)].map(
        (m) => [m[1], m[2]],
      ),
    );
    source = read("shared/layout.html").replace(
      /{% block (\w+) %}([\s\S]*?){% endblock %}/g,
      (_, key, def) => (key === "head" ? def : (blocks[key] ?? "")),
    );
    if (title)
      source =
        '{% with page_title="' + title + '" %}' + source + "{% endwith %}";
  }
  let code = `templates[${json(file)}]=function(c){let out='';\n`;
  const add = (expr) => (code += "out+=" + expr + ";\n");
  for (const token of source.split(/({{.*?}}|{%.*?%}|{#.*?#})/gs)) {
    if (!token || token.startsWith("{#")) continue;
    if (token.startsWith("{{")) {
      let [key, filter = ""] = token
        .slice(2, -2)
        .trim()
        .split("|")
        .map((x) => x.trim());
      add(`value(${ref(key)},${json(filter)})`);
      continue;
    }
    if (!token.startsWith("{%")) {
      add(json(token));
      continue;
    }
    const tag = token.slice(2, -2).trim();
    const [op, a, b, d] = tag.split(" ");
    const attrs = Object.fromEntries(
      [...tag.matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|(True))/g)].map((m) => [
        m[1],
        m[2] ?? m[3] ?? true,
      ]),
    );
    switch (op) {
      case "if":
        code += `if(${condition(tag.slice(3))}){`;
        break;
      case "elif":
        code += `}else if(${condition(tag.slice(5))}){`;
        break;
      case "else":
        code += "}else{";
        break;
      case "for":
        code += `{let parent=c;for(const [i,item] of (${ref(d)}||[]).entries()){c={...parent,${a}:item,forloop:{counter:i+1}};`;
        break;
      case "endfor":
        code += "}c=parent;}";
        break;
      case "with":
        code += `{let parent=c;c={...parent,...${json(attrs)}};`;
        break;
      case "endwith":
        code += "c=parent;}";
        break;
      case "endif":
        code += "}";
        break;
      case "include":
        add(
          `templates[${a}](${b ? `{...c,...${json(attrs)}${d.startsWith("title=details") ? ",title:c.details.bookmark.resolved_title" : ""}}` : "c"})`,
        );
        break;
      case "url":
        add(`route(${a},${b ? ref(b) : "0"})`);
        break;
      case "static":
        add(`'/static/'+value(${ref(a)})`);
        break;
      case "formfield":
        add(
          `field(${json(a.split(".").at(-1))},${ref(a)}?.value,${json(attrs)})`,
        );
        break;
      case "formlabel":
        add(
          json(
            `<label for="id_${a.split(".").at(-1)}" class="form-label">${tag.split(/['"]/)[1]}</label>`,
          ),
        );
        break;
      case "formhelp":
        add(
          json(
            `<div id="id_${a.split(".").at(-1)}_help" class="form-input-hint">`,
          ),
        );
        break;
      case "endformhelp":
        add("'</div>'");
        break;
      case "markdown":
        add(`markdown(${ref(a)})`);
        break;
      case "pagination":
        add("templates['shared/pagination.html'](c)");
        break;
      case "bookmark_search":
        add("templates['bookmarks/search.html'](c)");
        break;
      case "replace_query_param":
        add("'user='+encodeURIComponent(c.bookmark_item.owner.username)");
        break;
      case "block":
      case "endblock":
      case "load":
      case "htmlmin":
      case "endhtmlmin":
      case "csrf_token":
      case "language":
      case "endlanguage":
        break;
      default:
        throw Error(file + " " + tag);
    }
  }
  return code + "return out}\n";
}
const files = readdirSync(root, { recursive: true }).filter((p) =>
  /\.(html|js|xml)$/.test(p),
);
writeFileSync(
  "src/templates.generated.js",
  `import {truth,value,field,route,markdown} from './html.js'
export const templates={}
` + files.map(compile).join(""),
);
