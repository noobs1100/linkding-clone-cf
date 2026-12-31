import { redirect, method, safePath, json, now } from "./common.js";
import { defaults, form } from "./html.js";
const bytes = (s) => new TextEncoder().encode(s);
const hex = (b) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
export const random = (n = 32) =>
  hex(crypto.getRandomValues(new Uint8Array(n)));
export const digest = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", bytes(s)));
async function derive(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return hex(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: bytes(salt),
        iterations: 100000,
      },
      key,
      256,
    ),
  );
}
const valid = async (user, password) =>
  crypto.subtle.timingSafeEqual(
    bytes(user.verifier),
    bytes(await derive(password, user.salt)),
  );
export async function identify(c) {
  const { req, stmt } = c;
  const header =
    (c.isAPI || /^\/static\/(favicon|preview)\//.test(c.path)) &&
    req.headers.get("Authorization");
  const session = req.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)ld_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const key = header
    ? header.match(/^(?:Token|Bearer)\s+(\S+)$/i)?.[1]
    : session;
  const sql = header
    ? "SELECT 1 FROM tokens WHERE digest=?"
    : "SELECT 1 FROM sessions WHERE digest=? AND expires>unixepoch()";
  c.key = key ? await digest(key) : "";
  const owner = await stmt(
    "SELECT username,profile," +
      (key ? "EXISTS(" + sql + ")" : "0") +
      " authenticated FROM owner",
    ...(key ? [c.key] : []),
  ).first();
  if (!owner) throw json({ detail: "Owner setup required." }, 503);
  c.auth = !!owner.authenticated;
  c.owner = owner;
  c.profile = { ...defaults, ...JSON.parse(owner.profile) };
  if (header && !c.auth) throw json({ detail: "Invalid token." }, 401);
  // For cookie-authenticated writes require a same-origin browser POST, including login.
  if (
    !header &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.get("Origin") !== c.url.origin
  )
    throw json({ detail: "Origin check failed." }, 403);
}
export async function authPage(c) {
  const { stmt, db, path, req, render } = c;
  const cookie = (key = "", age = 0) => ({
    "Set-Cookie": `ld_session=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${c.url.protocol === "https:" ? "; Secure" : ""}`,
  });
  if (path === "/logout") {
    method(c, "POST");
    await stmt("DELETE FROM sessions WHERE digest=?", c.key).run();
    return redirect("/login/", cookie());
  }
  if (path === "/password-change-done")
    return render("registration/password_change_done");
  method(c, "GET", "POST");
  const login = path === "/login";
  const template = login
    ? "registration/login"
    : "registration/password_change_form";
  if (c.method === "GET")
    return login && c.auth
      ? redirect("/bookmarks")
      : render(template, { form: form(), next: safePath(c.q.next) });
  const data = Object.fromEntries(await req.formData());
  const ip = await digest(req.headers.get("cf-connecting-ip") || "local");
  const [user, rate] = await Promise.all([
    stmt("SELECT username,salt,verifier FROM owner").first(),
    stmt(
      "SELECT failed FROM attempts WHERE ip=? AND expires>unixepoch()",
      ip,
    ).first(),
  ]);
  if (rate?.failed >= 10)
    throw json({ detail: "Too many attempts. Try again in 15 minutes." }, 429);
  if (
    !(await valid(user, String(login ? data.password : data.old_password))) ||
    (login && data.username !== user.username)
  ) {
    await stmt(
      "INSERT INTO attempts VALUES(?,1,unixepoch()+900) ON CONFLICT(ip) DO UPDATE SET failed=CASE WHEN expires<=unixepoch() THEN 1 ELSE failed+1 END,expires=unixepoch()+900",
      ip,
    ).run();
    return render(
      template,
      {
        next: safePath(data.next),
        form: form({}, { old_password: "Incorrect password." }),
      },
      422,
    );
  }
  const session = random();
  const ops = [
    stmt("DELETE FROM attempts WHERE ip=? OR expires<=unixepoch()", ip),
    stmt("DELETE FROM sessions WHERE expires<=unixepoch()"),
  ];
  if (!login) {
    if (
      data.new_password1 !== data.new_password2 ||
      String(data.new_password1 || "").length < 12
    )
      return render(
        template,
        {
          form: form(
            {},
            {
              new_password2:
                "Use at least 12 characters and enter the same password twice.",
            },
          ),
        },
        422,
      );
    const salt = random(16);
    ops.push(
      stmt(
        "UPDATE owner SET salt=?,verifier=?",
        salt,
        await derive(data.new_password1, salt),
      ),
      stmt("DELETE FROM sessions"),
    );
  }
  ops.push(
    stmt(
      "INSERT INTO sessions VALUES(?,unixepoch()+1209600)",
      await digest(session),
    ),
  );
  await db.batch(ops);
  return redirect(
    login ? safePath(data.next) : "/password-change-done/",
    cookie(session, 1209600),
  );
}
export async function token(c, name) {
  const key = random(20);
  await c
    .stmt(
      "INSERT INTO tokens(digest,name,created) VALUES(?,?,?)",
      await digest(key),
      name,
      now(),
    )
    .run();
  return key;
}
