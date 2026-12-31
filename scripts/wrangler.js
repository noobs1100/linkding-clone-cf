// Run Wrangler with wrangler.local.jsonc when it exists, else the template.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
const config = existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc";
const bin = process.platform === "win32" ? "wrangler.cmd" : "wrangler";
const { status, error } = spawnSync(
  "node_modules/.bin/" + bin,
  ["--config", config, ...process.argv.slice(2)],
  { stdio: "inherit", shell: process.platform === "win32" },
);
if (error) throw error;
process.exit(status ?? 1);
