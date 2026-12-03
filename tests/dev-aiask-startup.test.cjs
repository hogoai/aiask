const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {config,request,portFree} = require('../scripts/dev-aiask.cjs');
const valid = 'NEXT_PUBLIC_SUPABASE_URL=https://qvnmhmpebxltwegqmtpw.supabase.co\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic';
test('DEV target passes with synthetic public key',()=>assert.equal(config(valid).NEXT_PUBLIC_SUPABASE_URL,'https://qvnmhmpebxltwegqmtpw.supabase.co'));
test('rejects non-DEV target without printing a key',()=>assert.throws(()=>config(valid.replace('qvnmhmpebxltwegqmtpw','wrong-project')),/DEV target must/));
test('rejects secret keys',()=>assert.throws(()=>config(valid.replace('sb_publishable_synthetic','sb_secret_synthetic')),/Expected a DEV/));
test('rejects duplicate and unexpected config entries',()=>{
  assert.throws(()=>config(valid+'\nNEXT_PUBLIC_SUPABASE_URL=other'),/duplicate/);
  assert.throws(()=>config(valid+'\nSUPABASE_SERVICE_ROLE_KEY=synthetic'),/unsupported/);
});
test('rejects a legacy anon key claiming another project',()=>{
  const key='e30.'+Buffer.from(JSON.stringify({role:'anon',ref:'wrong-project'})).toString('base64url')+'.synthetic';
  assert.throws(()=>config(valid.replace('sb_publishable_synthetic',key)),/Expected a DEV/);
});
test('socket conflict and HTTP readiness use real local responses',async()=>{
  const server=http.createServer((req,res)=>res.writeHead(req.url==='/login'?307:200).end());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const port=server.address().port;
    assert.equal(await portFree(port,'127.0.0.1'),false);
    assert.equal((await request(port,'/')).status,200);
    assert.equal((await request(port,'/login')).status,307);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
