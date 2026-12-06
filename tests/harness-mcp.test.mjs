import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolHost } from '../server/tools/host.mjs';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const mcp = await import('../server/harness/mcp.mjs').catch(() => null);
test('original extensible MCP tools forward exact coordinator draft and addressed-message fields',async t=>{
 const calls=[],host={async describe(){return ['hive.delegate','hive.request'];},async invoke(call){calls.push(call);return {state:'succeeded',resultSummary:{registered:true}};}},server=await mcp.createMcpHost({toolHost:host,session:{activationId:'extension-activation',scopeId:'extension-scope'},getRequest:()=>({requestId:'extension-turn'})});t.after(()=>server.close());
 const call=(id,name,args)=>fetch(server.url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+server.token},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})}).then(r=>r.json()),ref={kind:'candidate',id:'exact-draft-file-0',version:1,digest:'a'.repeat(64)};
 assert.equal((await call(1,'hive_delegate',{operationId:'delegate-draft',goal:'Continue only this settled draft',inputs:[ref],provisionalInputs:[ref]})).result.isError,false);
 assert.equal((await call(2,'hive_request',{operationId:'addressed-reply',kind:'team.message',payload:{teamId:'exact-team',text:'Original reply',replyTo:'exact-message',recipientIds:['exact-member'],materialRefs:[ref]}})).result.isError,false);
 assert.deepEqual(calls[0].args.provisionalInputs,[ref]);assert.deepEqual(calls[1].args.payload,{teamId:'exact-team',text:'Original reply',replyTo:'exact-message',recipientIds:['exact-member'],materialRefs:[ref]});
});
test('mcp_requires_activation_token_and_forwards_only_granted_tools', async (t) => {
  assert.ok(mcp, 'scoped MCP host must exist');
  const { grant } = await toolWorkspace(t);
  grant.toolIds = ['file.write', 'file.read'];
  const receipts = new Map(), activities = [];
  const host = createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts, commands: {} });
  const server = await mcp.createMcpHost({ toolHost: host, session: { activationId: 'activation-1', scopeId: 'scope-1' }, getRequest: () => ({ requestId: 'r1' }), onActivity(value) { activities.push(value); } });
  t.after(() => server.close());
  const call = (id, method, params, token = server.token) => fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  assert.equal((await call(1, 'tools/list', {}, 'wrong')).status, 403);
  const inventory = await (await call(2, 'tools/list', {})).json();
  assert.deepEqual(inventory.result.tools.map((tool) => tool.name).sort(), ['file_read', 'file_write']);
  const args = { path: 'candidate/answer.txt', content: '42', operationId: 'write-answer' };
  assert.equal((await (await call(3, 'tools/call', { name: 'file_write', arguments: args })).json()).result.isError, false);
  assert.equal(await readFile(join(grant.writeRoot, 'answer.txt'), 'utf8'), '42');
  const wrong = await (await call(4, 'tools/call', { name: 'file_write', arguments: { ...args, content: 'bad' } })).json();
  assert.equal(wrong.result.isError, true);
  assert.equal(await readFile(join(grant.writeRoot, 'answer.txt'), 'utf8'), '42');
  const read = await (await call(5, 'tools/call', { name: 'file_read', arguments: { path: 'source/input.txt' } })).json();
  assert.equal(JSON.stringify([read, activities, [...receipts]]).includes(server.token), false, 'authentication material must not be a tracing ID');
});

test('duplicate_inflight_rpc_id_does_not_overwrite_or_repeat_work', async (t) => {
  assert.ok(mcp, 'scoped MCP host must exist');
  const { grant } = await toolWorkspace(t);
  let held = false, release;
  const barrier = new Promise((done) => { release = done; });
  const host = createToolHost({ scopeRepository: { async get() { if (held) await barrier; return grant; } }, receipts: new Map(), commands: {} });
  let admitted;
  const started = new Promise((done) => { admitted = done; });
  const server = await mcp.createMcpHost({ toolHost: host, session: { activationId: 'activation-1', scopeId: 'scope-1' }, getRequest: () => ({ requestId: 'r' }), onActivity() { admitted(); } });
  const call = (path, operationId) => fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + server.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'file_write', arguments: { path, content: '42', operationId } } }) }).then((res) => res.json());
  try {
    held = true;
    const first = call('candidate/first.txt', 'first');
    await started;
    const second = call('candidate/second.txt', 'second');
    await new Promise((done) => setTimeout(done, 30));
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.result.isError, false);
    assert.equal(b.error?.code, -32600);
    await assert.rejects(readFile(join(grant.writeRoot, 'second.txt')), { code: 'ENOENT' });
  } finally { release(); await server.close(); }
});
