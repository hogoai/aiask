const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");
let importCounter = 0;

async function previewConfig(url = "", branch = "feature/conversational-home", target = "preview", key = "synthetic") {
  const keys = ["VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
  const prior = Object.fromEntries(keys.map(name => [name, process.env[name]]));
  process.env.VERCEL_ENV = target;
  if (branch === undefined) delete process.env.VERCEL_GIT_COMMIT_REF; else process.env.VERCEL_GIT_COMMIT_REF = branch;
  if (url) process.env.NEXT_PUBLIC_SUPABASE_URL = url; else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (key) process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key; else delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    const configUrl = pathToFileURL(resolve("next.config.mjs"));
    configUrl.searchParams.set("test", String(++importCounter));
    const config = (await import(configUrl.href)).default;
    return config.env?.NEXT_PUBLIC_SUPABASE_URL ?? "unset";
  } finally {
    for (const [name, value] of Object.entries(prior)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

test("only conversational Preview defaults to AIASK-DEV", async () => {
  assert.equal(await previewConfig(), "https://qvnmhmpebxltwegqmtpw.supabase.co");
  assert.equal(await previewConfig("", "feature/simple-mode"), "unset");
  assert.equal(await previewConfig("", undefined, "production"), "unset");
});

test("reject a different project or absent key on conversational Preview", async () => {
  await assert.rejects(previewConfig("https://other.supabase.co"), /requires AIASK-DEV/);
  await assert.rejects(previewConfig("", undefined, undefined, ""), /Missing Supabase/);
});
