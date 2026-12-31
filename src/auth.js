import { redirect, method, safePath, json, now } from "./common.js";
import { defaults, form } from "./html.js";
const bytes = (s) => new TextEncoder().encode(s);
import {hex, passwordKey, verifier} from "./password.js";
export const random = (n = 32) =>
  hex(crypto.getRandomValues(new Uint8Array(n)));
export const digest = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", bytes(s)));
const isKey = (key) => typeof key === "string" && /^[0-9a-f]{64}$/.test(key);
async function valid(user, data, login) {
  // Existing installs keep their original POST format until upgraded.
  const v2 = user.verifier.startsWith("v2:");
  if (v2 && !isKey(data.proof)) return false;
  const candidate = v2 ? await verifier(data.proof)
    : await passwordKey(String((login ? data.password : data.old_password) || ""), user.salt, 100000);
  return candidate.length === user.verifier.length && crypto.subtle.timingSafeEqual(
    bytes(user.verifier),bytes(candidate));
}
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
  const user = await stmt("SELECT username,salt,verifier FROM owner").first();
  const v2 = user.verifier.startsWith("v2:");
  const page = (vars, status) => render(template,{...vars,password_salt: v2 ? user.salt : ""},status);
  if (c.method === "GET")
    return login && c.auth
      ? redirect("/bookmarks")
      : page({ form: form(), next: safePath(c.q.next) });
  const data = Object.fromEntries(await req.formData());
  const ip = await digest(req.headers.get("cf-connecting-ip") || "local");
  // Count the attempt before checking it, so parallel requests cannot all
  // pass the limit. A successful attempt clears the counter below.
  const rate = await stmt(
    "INSERT INTO attempts VALUES(?,1,unixepoch()+900) ON CONFLICT(ip) DO UPDATE SET failed=CASE WHEN expires<=unixepoch() THEN 1 ELSE failed+1 END,expires=unixepoch()+900 RETURNING failed",
    ip,
  ).first();
  if (rate.failed > 10)
    throw json({ detail: "Too many attempts. Try again in 15 minutes." }, 429);
  if (v2 && !data.proof && (data.password || data.old_password))
    return page(
      {
        next: safePath(data.next),
        form: form({}, { old_password: "Turn on JavaScript to sign in or change your password." }),
      },
      422,
    );
  if (
    !(await valid(user, data,login)) ||
    (login && data.username !== user.username)
  ) {
    return page(
      {
        next: safePath(data.next),
        form: form({}, { old_password: "Incorrect password." }),
      },
      422,
    );
  }
  const session = random();
  const ops = [
    // Abort the transaction if a concurrent password change won the race.
    stmt("INSERT INTO owner(id,username,salt,verifier,feed_key) SELECT 0,'','','','' WHERE NOT EXISTS (SELECT 1 FROM owner WHERE verifier=?)",user.verifier),
    stmt("DELETE FROM attempts WHERE ip=? OR expires<=unixepoch()", ip),
    stmt("DELETE FROM sessions WHERE expires<=unixepoch()"),
  ];
  if (!login) {
    if (
      v2 ? (!isKey(data.new_proof) || !/^[a-f0-9]{32}$/.test(data.new_salt) || data.new_salt===user.salt)
      : (data.new_password1 !== data.new_password2 ||
      String(data.new_password1 || "").length < 12)
    )
      return page(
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
    const salt = v2 ? data.new_salt : random(16);
    ops.push(
      stmt(
        "UPDATE owner SET salt=?,verifier=?",
        salt,
        v2 ? await verifier(data.new_proof) : await passwordKey(data.new_password1,salt,100000),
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
  try {
    await db.batch(ops);
  } catch (e) {
    const now = await stmt("SELECT verifier FROM owner").first();
    if (now?.verifier === user.verifier) throw e;
    return page(
      {
        next: safePath(data.next),
        form: form({}, { old_password: "The password was just changed. Please try again." }),
      },
      409,
    );
  }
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
