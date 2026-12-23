const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { NextRequest } = require("next/server");

const oldLoader = require.extensions[".ts"];
const oldLoad = Module._load;
let verify = async () => ({ data: { claims: { sub: "synthetic-owner" } }, error: null });
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "@supabase/ssr") return { createServerClient: () => ({ auth: { getClaims: () => verify() } }) };
  return oldLoad.call(this, request, ...args);
};
const { proxy } = require("../src/proxy.ts");
Module._load = oldLoad;
if (oldLoader) require.extensions[".ts"] = oldLoader;
else delete require.extensions[".ts"];

async function check(path) {
  return proxy(new NextRequest("https://preview.example.invalid" + path));
}

test("Workspace remains accessible with valid claims and spreadsheet experiment disabled", async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const spreadsheet = process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic.supabase.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic-public-key";
  delete process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS;
  try {
    verify = async () => ({ data: { claims: { sub: "synthetic-owner" } }, error: null });
    const response = await check("/workspace?tab=conversations");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("location"), null);
  } finally {
    if (url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = url;
    if (key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key;
    if (spreadsheet === undefined) delete process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS;
    else process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS = spreadsheet;
  }
});

test("Auth exceptions fail closed with a distinct verification error and preserve the return route", async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic.supabase.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic-public-key";
  try {
    verify = async () => { throw new Error("Synthetic Auth network failure"); };
    const response = await check("/workspace?tab=conversations");
    assert.equal(response.status, 307);
    const location = new URL(response.headers.get("location"));
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("next"), "/workspace?tab=conversations");
    assert.equal(location.searchParams.get("error"), "verification");
    verify = async () => ({ data: { claims: null }, error: new Error("Synthetic rejected claims") });
    const rejected = await check("/workspace");
    assert.equal(new URL(rejected.headers.get("location")).searchParams.get("error"), "verification");
    verify = async () => ({ data: { claims: null }, error: null });
    const signedOut = await check("/workspace");
    assert.equal(new URL(signedOut.headers.get("location")).searchParams.get("error"), null);
  } finally {
    if (url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = url;
    if (key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key;
  }
});
