const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const projects = require("../supabase/projects.json");
const scripts = ["backup-aiask.ps1", "restore-aiask.ps1"].map(name => resolve("scripts", name));
const windowsOnly = process.platform === "win32" ? false : "requires Windows PowerShell";
const tables = ["ai_conversation_messages", "ai_conversations", "calendar_events", "documents", "generated_files", "ideas",
  "proactive_workspace_state", "tasks", "workspace_import_batches", "workspace_import_items", "workspace_members", "workspaces"];

test("backup scripts use the recorded projects and contain only ASCII", () => {
  for (const script of scripts) {
    const source = fs.readFileSync(script, "utf8");
    assert.ok(source.includes(`production = '${projects.production}'; test = '${projects.test}'`));
    assert.match(source, /^[\x00-\x7f]*$/, "Windows PowerShell 5.1 misreads other characters");
  }
});

function run(script, args) {
  return new Promise(done => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args], { windowsHide: true });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    child.stderr.on("data", data => { output += data; });
    child.on("close", code => done({ code, output }));
  });
}

async function fakeSupabase(state) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url, "http://127.0.0.1");
      const json = (value, headers = {}) => response.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(value));
      const body = Buffer.concat(chunks);
      if (request.headers.apikey !== "sb_secret_synthetic" || request.headers.authorization || /mozilla/i.test(request.headers["user-agent"]))
        return response.writeHead(401).end();
      if (url.pathname === "/rest/v1/") return json({ definitions: Object.fromEntries(state.visible.map(name =>
        [name, { properties: { id: { description: "Note:\nThis is a Primary Key.<pk/>" }, title: {} } }])) });
      if (url.pathname.startsWith("/rest/v1/")) {
        const rows = state.rows[url.pathname.slice(9)] ?? [];
        const offset = Number(url.searchParams.get("offset"));
        const page = rows.slice(offset, offset + Number(url.searchParams.get("limit")));
        assert.equal(url.searchParams.get("order"), "id");
        return json(page, { "Content-Range": page.length ? `${offset}-${offset + page.length - 1}/${rows.length}` : `*/${rows.length}` });
      }
      if (url.pathname === "/auth/v1/admin/users") return json({ users: state.users });
      if (url.pathname === "/storage/v1/bucket") return json([{ id: "synthetic-files" }]);
      if (url.pathname === "/storage/v1/object/list/synthetic-files") {
        const { prefix } = JSON.parse(body);
        return json(prefix ? [{ id: "1", name: "a b.txt", metadata: { size: state.reportedSize, mimetype: "text/plain" } }] : [{ id: null, name: "owner" }]);
      }
      const path = decodeURIComponent(url.pathname);
      if (request.method === "POST") { state.uploads.push([path, request.headers["content-type"], body.toString()]); return json({}); }
      if (path === "/storage/v1/object/synthetic-files/owner/a b.txt") return response.writeHead(200).end(state.file);
      response.writeHead(404).end();
    });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("a backup is verified, restorable, and rejected when incomplete", { skip: windowsOnly }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), "aiask-backup-test-"));
  const state = { visible: tables, reportedSize: 14, file: Buffer.from("文件内容\r\n"), uploads: [],
    users: [{ id: "00000000-0000-4000-8000-000000000001", email: "synthetic@example.invalid", identities: null }],
    rows: { tasks: Array.from({ length: 450 }, (_, id) => ({ id, title: `任务 $1 ${id}` })) } };
  const { server, baseUrl } = await fakeSupabase(state);
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const backup = () => run(scripts[0], ["-Root", root, "-BaseUrl", baseUrl]);

  const first = await backup();
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /OK .* 12 tables, 450 rows, 1 accounts, 1 files/);
  const [name] = fs.readdirSync(join(root, "production"));
  const folder = join(root, "production", name);
  const saved = fs.readdirSync(join(folder, "tables")).sort().flatMap(file => JSON.parse(fs.readFileSync(join(folder, "tables", file), "utf8")));
  assert.deepEqual(saved, state.rows.tasks);
  assert.deepEqual(fs.readFileSync(join(folder, "files", "00000.bin")), state.file);

  const restore = await run(scripts[1], ["-Backup", folder]);
  assert.equal(restore.code, 0, restore.output);
  const sql = fs.readdirSync(join(folder, "restore-sql")).sort().map(file => fs.readFileSync(join(folder, "restore-sql", file), "utf8"));
  assert.equal(sql[0].split("insert into public.tasks").length, 4);
  assert.ok(sql[0].includes("任务 $1 449") && sql[0].startsWith("begin;\nset local session_replication_role = replica;"));
  assert.match(sql.at(-1), /select 'tasks', 450, \(select count\(\*\) from public\.tasks\)/);
  const upload = await run(scripts[1], ["-Backup", folder, "-UploadFiles", "-BaseUrl", baseUrl]);
  assert.equal(upload.code, 0, upload.output);
  assert.deepEqual(state.uploads, [["/storage/v1/object/synthetic-files/owner/a b.txt", "text/plain", "文件内容\r\n"]]);

  state.reportedSize = 99;
  const incomplete = await backup();
  assert.equal(incomplete.code, 1);
  assert.match(incomplete.output, /FAILED .*incomplete/);
  state.visible = tables.slice(1);
  assert.match((await backup()).output, /cannot be read: ai_conversation_messages/);
  assert.equal(fs.readdirSync(join(root, "production")).filter(item => !item.endsWith(".partial")).length, 1);
  assert.match(fs.readFileSync(join(root, "last-backup-production.txt"), "utf8"), /^FAILED/);
});
