const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {config,request,portFree,buildChildEnvironment} = require('../scripts/dev-aiask.cjs');
const {production,test:testRef} = require('../supabase/projects.json');
const valid = 'NEXT_PUBLIC_SUPABASE_URL=https://axpymxchbzpjbkxxwapn.supabase.co\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic';
test('DEV target passes with synthetic public key',()=>assert.equal(config(valid).NEXT_PUBLIC_SUPABASE_URL,'https://axpymxchbzpjbkxxwapn.supabase.co'));
test('rejects non-DEV target without printing a key',()=>assert.throws(()=>config(valid.replace(testRef,'wrong-project')),/DEV target must/));
test('refuses to start DEV against the production project',()=>assert.throws(()=>config(valid.replace(testRef,production)),/DEV target must/));
test('rejects secret keys',()=>assert.throws(()=>config(valid.replace('sb_publishable_synthetic','sb_secret_synthetic')),/Expected a DEV/));
test('rejects duplicate and unexpected config entries',()=>{
  assert.throws(()=>config(valid+'\nNEXT_PUBLIC_SUPABASE_URL=other'),/duplicate/);
  assert.throws(()=>config(valid+'\nSUPABASE_SERVICE_ROLE_KEY=synthetic'),/unsupported/);
});
test('rejects a legacy anon key claiming another project',()=>{
  const key='e30.'+Buffer.from(JSON.stringify({role:'anon',ref:'wrong-project'})).toString('base64url')+'.synthetic';
  assert.throws(()=>config(valid.replace('sb_publishable_synthetic',key)),/Expected a DEV/);
});
const deepseek = [
  'DEEPSEEK_API_KEY=synthetic-dev-key',
  'DEEPSEEK_BASE_URL=https://api.deepseek.com',
  'DEEPSEEK_MODEL=deepseek-flash',
].join('\n');
test('accepts explicit DeepSeek credentials only for the official HTTPS endpoint',()=>{
  const result = config(valid + '\n' + deepseek);
  assert.equal(result.DEEPSEEK_API_KEY,'synthetic-dev-key');
  assert.equal(result.DEEPSEEK_BASE_URL,'https://api.deepseek.com');
  assert.equal(result.DEEPSEEK_MODEL,'deepseek-flash');
  assert.throws(()=>config(valid + '\n' + deepseek.replace('https://api.deepseek.com','https://example.com')),/must be https/);
});
test('keeps production and .env.local credentials out of the DEV child process',()=>{
  const settings = config(valid + '\n' + deepseek);
  const child = buildChildEnvironment(settings,{
    PATH:'synthetic-path',
    NODE_OPTIONS:'--require synthetic-hook',
    NEXT_PUBLIC_SUPABASE_URL:'https://production.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY:'synthetic-production-service-key',
    DEEPSEEK_API_KEY:'synthetic-inherited-key',
    OPENAI_API_KEY:'synthetic-production-openai-key',
    PROD_DATABASE_URL:'synthetic-production-database-url',
  },new Set([
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'DEEPSEEK_API_KEY',
    'OPENAI_API_KEY',
    'PROD_DATABASE_URL',
    'NEXT_PUBLIC_SITE_URL',
  ]));
  assert.equal(child.PATH,'synthetic-path');
  assert.equal(child.NODE_OPTIONS,undefined);
  assert.equal(child.NEXT_PUBLIC_SUPABASE_URL,'https://axpymxchbzpjbkxxwapn.supabase.co');
  assert.equal(child.SUPABASE_SERVICE_ROLE_KEY,'');
  assert.equal(child.DEEPSEEK_API_KEY,'synthetic-dev-key');
  assert.equal(child.OPENAI_API_KEY,'');
  assert.equal(child.PROD_DATABASE_URL,'');
  assert.equal(child.NEXT_PUBLIC_SITE_URL,'');
});
test('does not fall back to inherited DeepSeek credentials when DEV config omits the key',()=>{
  const settings = config(valid);
  const child = buildChildEnvironment(settings,{DEEPSEEK_API_KEY:'synthetic-inherited-key'},new Set(['DEEPSEEK_API_KEY']));
  assert.equal(child.DEEPSEEK_API_KEY,'');
  assert.equal(child.DEEPSEEK_BASE_URL,'http://127.0.0.1:1');
  assert.equal(child.DEEPSEEK_MODEL,'dev-disabled');
});
test('socket conflict and HTTP readiness use real local responses',async t=>{
  const server=http.createServer((req,res)=>res.writeHead(req.url==='/login'?307:200).end());
  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
  } catch (error) {
    if (error?.code === 'EPERM') { t.skip('This execution environment does not permit loopback sockets.'); return; }
    throw error;
  }
  try {
    const port=server.address().port;
    assert.equal(await portFree(port,'127.0.0.1'),false);
    assert.equal((await request(port,'/')).status,200);
    assert.equal((await request(port,'/login')).status,307);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
