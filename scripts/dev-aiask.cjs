/* Local DEV supervisor. No database writes; no dependency on PowerShell policy. */
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const runtime = path.join(root, '.aiask-dev');
const statePath = path.join(runtime, 'state.json');
const ref = require('../supabase/projects.json').test;
const url = `https://${ref}.supabase.co`;
const args = process.argv.slice(2);
const mode = args.includes('--webpack') ? 'webpack' : 'turbopack';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function request(port, route, timeout = 20000, method = 'GET', headers = {}) {
  return new Promise(resolve => {
    const start = Date.now();
    const req = http.request({host:'127.0.0.1', port, path:route, method, headers}, res => {
      res.resume();
      res.on('end', () => resolve({status:res.statusCode, ms:Date.now()-start}));
    });
    req.setTimeout(timeout, () => req.destroy(new Error('HTTP_TIMEOUT')));
    req.on('error', e => resolve({error:e.code || e.message, ms:Date.now()-start}));
    req.end();
  });
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function portFree(port, host) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.on('error', e => resolve(e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL'));
    server.listen({host, port, exclusive:true}, () => server.close(() => resolve(true)));
  });
}
const DEV_CONFIG_NAMES = new Set([
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_BASE_URL",
  "DEEPSEEK_MODEL",
]);
const NEXT_ENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"];
const sensitiveEnvironmentName = /(?:SUPABASE|OPENAI|DEEPSEEK|DATABASE|POSTGRES|API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|PROD|PRODUCTION)/i;

function environmentFileKeys(content) {
  const keys = new Set();
  for (const raw of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const match = raw.match(/^\s*(?:export\s+)?([\w.-]+)\s*=/);
    if (match) keys.add(match[1]);
  }
  return keys;
}
function nextEnvFileKeys() {
  const keys = new Set();
  for (const filename of NEXT_ENV_FILES) {
    let content;
    try {
      content = fs.readFileSync(path.join(root, filename), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw new Error("Unable to verify Next.js environment isolation; DEV startup aborted.");
    }
    for (const name of environmentFileKeys(content)) keys.add(name);
  }
  return keys;
}
function config(content = fs.readFileSync(path.join(root, ".env.aiask-dev.local"), "utf8")) {
  const settings = {};
  for (const raw of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const match = raw.match(/^\s*([\w.-]+)\s*=\s*(.*?)\s*$/);
    if (!match || !DEV_CONFIG_NAMES.has(match[1])) {
      throw new Error("DEV config contains an unsupported setting.");
    }
    if (Object.prototype.hasOwnProperty.call(settings, match[1])) {
      throw new Error("DEV config contains a duplicate setting.");
    }
    settings[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  if (settings.NEXT_PUBLIC_SUPABASE_URL !== url) throw new Error("DEV target must be " + ref + ".");
  const key = settings.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
  if (!key.startsWith("sb_publishable_")) {
    let claims;
    try { claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()); } catch {}
    if (key.split(".").length !== 3 || claims?.role !== "anon" || claims?.ref !== ref) {
      throw new Error("Expected a DEV publishable/anon key; value hidden.");
    }
  }

  const configuredDeepSeekKey = (settings.DEEPSEEK_API_KEY || "").trim();
  const deepSeekKey = configuredDeepSeekKey === "your_deepseek_api_key_here" ? "" : configuredDeepSeekKey;
  const baseUrl = (settings.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim();
  let parsedBaseUrl;
  try { parsedBaseUrl = new URL(baseUrl); } catch {}
  if (!parsedBaseUrl
    || parsedBaseUrl.protocol !== "https:"
    || parsedBaseUrl.hostname !== "api.deepseek.com"
    || !["", "/"].includes(parsedBaseUrl.pathname)
    || parsedBaseUrl.username
    || parsedBaseUrl.password
    || parsedBaseUrl.search
    || parsedBaseUrl.hash) {
    throw new Error("DEV DeepSeek base URL must be https://api.deepseek.com.");
  }

  return {
    NEXT_PUBLIC_SUPABASE_URL: settings.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
    DEEPSEEK_API_KEY: deepSeekKey,
    DEEPSEEK_BASE_URL: parsedBaseUrl.origin,
    DEEPSEEK_MODEL: (settings.DEEPSEEK_MODEL || "deepseek-flash").trim() || "deepseek-flash",
  };
}
function buildChildEnvironment(settings, inheritedEnv = process.env, envFileVariables = nextEnvFileKeys(), swcCache = path.join(root, ".swc")) {
  const childEnv = { ...inheritedEnv };
  for (const name of Object.keys(childEnv)) {
    if (name.startsWith("NEXT_")
      || name === "NODE_OPTIONS"
      || name === "NODE_PATH"
      || sensitiveEnvironmentName.test(name)) {
      delete childEnv[name];
    }
  }

  // Next.js loads .env.local automatically. Seed its existing keys as empty so only
  // the explicit DEV allowlist above can populate the child process environment.
  for (const name of envFileVariables) childEnv[name] = "";
  Object.assign(childEnv, settings);

  const deepSeekConfigured = Boolean(settings.DEEPSEEK_API_KEY?.trim());
  Object.assign(childEnv, {
    SWC_NATIVE_BINDING_CACHE: swcCache,
    NEXT_TELEMETRY_DISABLED: "1",
    OPENAI_API_KEY: "",
    OPENAI_BASE_URL: "http://127.0.0.1:1",
    OPENAI_MODEL: "dev-disabled",
    DEEPSEEK_API_KEY: deepSeekConfigured ? settings.DEEPSEEK_API_KEY : "",
    DEEPSEEK_BASE_URL: deepSeekConfigured ? settings.DEEPSEEK_BASE_URL : "http://127.0.0.1:1",
    DEEPSEEK_MODEL: deepSeekConfigured ? settings.DEEPSEEK_MODEL : "dev-disabled",
    AI_RATE_LIMIT_OVERRIDES: "{}",
  });
  return childEnv;
}
async function main() {
  fs.mkdirSync(runtime,{recursive:true});
  if (args.some(arg => !['--webpack','--turbopack','--stop'].includes(arg))) throw new Error('Supported: --webpack, --turbopack, --stop');
  if (args.includes('--webpack') && args.includes('--turbopack')) throw new Error('Choose one compiler.');
  let state;
  try { state = JSON.parse(fs.readFileSync(statePath,'utf8')); } catch {}
  if (args.includes('--stop')) {
    if (!state || !alive(state.pid)) { console.log('No managed DEV server is running.'); return; }
    const result = await request(state.controlPort, '/stop', 5000, 'POST', {'x-aiask-token':state.token});
    if (result.status !== 202) throw new Error('Managed shutdown was not acknowledged; no unrelated process was stopped.');
    console.log('DEV shutdown requested.'); return;
  }
  const devSettings = config(); // Validate before probing or starting the application.
  const swcCache = process.env.AIASK_SWC_CACHE || path.join(root,'.swc');
  if (!path.isAbsolute(swcCache)) throw new Error('AIASK_SWC_CACHE must be an absolute directory path.');
  if (state && alive(state.pid)) throw new Error(`Managed DEV already running (PID ${state.pid}). Open http://127.0.0.1:3001 or use stop-aiask-dev.cmd.`);
  for (const port of [3000,3001]) {
    for (const host of ['127.0.0.1','::']) {
      if (!await portFree(port,host)) throw new Error(`Port ${port} is occupied. No process was stopped. Close the other app server first; DEV will not switch ports.`);
    }
  }
  const lockPath = path.join(runtime,'startup.lock');
  try { fs.writeFileSync(lockPath,String(process.pid),{flag:'wx'}); }
  catch {
    const owner = Number(fs.readFileSync(lockPath,'utf8'));
    if (alive(owner)) throw new Error(`Another DEV startup owns the lock (PID ${owner}).`);
    fs.unlinkSync(lockPath);
    fs.writeFileSync(lockPath,String(process.pid),{flag:'wx'});
  }
  let child, stopping = false, log;
  const cleanup = () => {
    try { const s=JSON.parse(fs.readFileSync(statePath,'utf8')); if(s.pid===process.pid) fs.unlinkSync(statePath); } catch {}
    try { if(fs.readFileSync(lockPath,'utf8')===String(process.pid)) fs.unlinkSync(lockPath); } catch {}
  };
  process.on('exit',cleanup);
  const started = Date.now();
  const run = `${new Date().toISOString().replace(/[:.]/g,'-')}-${mode}`;
  log = fs.createWriteStream(path.join(runtime,`${run}.log`));
  const say = message => { const line=`[${new Date().toISOString()}] ${message}\n`; process.stdout.write(line); log.write(line); };
  const stop = () => {
    if (stopping) return; stopping=true;
    say('Stopping only the child process tree created by this supervisor.');
    if (child?.pid && process.platform==='win32') {
      const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      killer.on('error',()=>{say('Shutdown failed. Keep this window open and inspect the child process.');stopping=false;});
    } else if (child) child.kill('SIGTERM');
    else process.exit(0);
  };
  process.on('SIGINT',stop); process.on('SIGTERM',stop);
  const token=crypto.randomBytes(24).toString('hex');
  const control=http.createServer((req,res)=>{
    if(req.url!=='/stop'||req.method!=='POST'||req.headers['x-aiask-token']!==token){res.writeHead(403).end();return;}
    res.writeHead(202).end(); setImmediate(stop);
  });
  await new Promise((resolve,reject)=>{control.once('error',reject);control.listen(0,'127.0.0.1',resolve);});
  fs.writeFileSync(statePath,JSON.stringify({pid:process.pid,controlPort:control.address().port,token,mode}));
  const env = buildChildEnvironment(devSettings, process.env, nextEnvFileKeys(), swcCache);
  fs.mkdirSync(env.SWC_NATIVE_BINDING_CACHE,{recursive:true});
  say(`DEV ${ref}; ${mode}; fixed origin http://127.0.0.1:3001; Node ${process.version}`);
  say(`Physical memory: total ${Math.round(os.totalmem()/1048576)} MB; available ${Math.round(os.freemem()/1048576)} MB.`);
  if(os.freemem()<512*1048576) say('LOW MEMORY: close unused applications yourself before compiling. No unrelated process will be stopped.');
  say(`Log: .aiask-dev/${run}.log. Waiting for real HTTP 200, not just Next Ready.`);
  child=spawn(process.execPath,[require.resolve('next/dist/bin/next'), 'dev',`--${mode}`,'--hostname','127.0.0.1','--port','3001'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let nextReady=false;
  let tail='';
  const output=data=>{
    const text=data.toString(); process.stdout.write(text); log.write(text);
    tail=(tail+text.replace(/\x1b\[[0-9;]*m/g,'')).slice(-1500);
    if(!nextReady && /Ready in/.test(tail)){nextReady=true;say(`Next ready: ${Date.now()-started} ms; HTTP readiness pending.`);}
  };
  child.stdout.on('data',output);child.stderr.on('data',output);
  child.on('error',e=>{say(`Spawn failed: ${e.code}`);control.close();process.exitCode=1;});
  child.on('exit',code=>{say(`Server exited: ${code}.`);control.close();cleanup();log.end();process.exit(stopping?0:(code||1));});
  const deadline=Date.now()+300000;
  while(!stopping && Date.now()<deadline) {
    if(!nextReady){await sleep(2000);continue;}
    const result=await request(3001,'/',30000);
    say(`Homepage probe: ${JSON.stringify(result)}`);
    if(result.status===200){
      say(`HTTP READY: homepage 200; total ${Date.now()-started} ms.`);
      for(const route of ['/workspace','/?view=inbox','/?view=documents']) {
        if(stopping) return;
        const check=await request(3001,route,30000);
        say(`Route ${route}: ${JSON.stringify(check)}${[302,303,307,308].includes(check.status)?' (sign-in required; authenticated content NOT verified)':''}`);
      }
      say('Startup checks complete. Keep this window open. Ctrl+C or stop-aiask-dev.cmd stops this DEV server.');
      return;
    }
    await sleep(5000);
  }
  if(!stopping) say('NOT READY after 5 minutes. Inspect compilation/network errors above. Server retained for diagnosis; no cache was deleted.');
}
module.exports = {config, request, portFree, environmentFileKeys, nextEnvFileKeys, buildChildEnvironment};
if (require.main === module) main().catch(e=>{console.error(`AIASK DEV: ${e.message}`);process.exitCode=1;});
