// Bootstrap offline. Only a salted verifier goes to D1, never the password.
import { randomBytes } from "node:crypto";
import { passwordKey, verifier as wrap } from "../src/password.js";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
const mode = process.argv[2];
if (!["--local", "--remote"].includes(mode))
  throw Error("Specify --local or --remote");
const username = process.env.LD_USER || "admin";
if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(username)) throw Error("Invalid username");
const password = randomBytes(24).toString("base64url"),
  salt = randomBytes(16).toString("hex");
const verifier = await wrap(await passwordKey(password,salt));
mkdirSync(".local", { recursive: true, mode: 0o700 });
const path = ".local/" + mode.slice(2);
writeFileSync(path + ".txt", username + "\n" + password + "\n", {
  flag: "wx",
  mode: 0o600,
});
writeFileSync(
  path + ".sql",
  `INSERT INTO owner(id,username,salt,verifier,feed_key) VALUES(1,'${username}','${salt}','${verifier}','${randomBytes(20).toString("hex")}');`,
  { mode: 0o600 },
);
try {
  execFileSync(
    process.execPath,
    ["scripts/wrangler.js", "d1", "execute", "DB", mode, "--yes", "--file", path + ".sql"],
    { stdio: "inherit" },
  );
  console.log("Login saved to " + path + ".txt");
} finally {
  unlinkSync(path + ".sql");
}
