const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

function previewConfig(url = "", branch = "feature/conversational-home", target = "preview", key = "synthetic") {
  return execFileSync(process.execPath, ["--input-type=module", "-e",
    'import config from "./next.config.mjs"; console.log(config.env?.NEXT_PUBLIC_SUPABASE_URL ?? "unset")'],
    { encoding: "utf8", stdio: "pipe", env: {
      VERCEL_ENV: target, VERCEL_GIT_COMMIT_REF: branch,
      NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key
    } }).trim();
}

test("only conversational Preview defaults to AIASK-DEV", () => {
  assert.equal(previewConfig(), "https://qvnmhmpebxltwegqmtpw.supabase.co");
  assert.equal(previewConfig("", "feature/simple-mode"), "unset");
  assert.equal(previewConfig("", undefined, "production"), "unset");
});

test("reject a different project or absent key on conversational Preview", () => {
  assert.throws(() => previewConfig("https://other.supabase.co"), /requires AIASK-DEV/);
  assert.throws(() => previewConfig("", undefined, undefined, ""), /Missing Supabase/);
});
