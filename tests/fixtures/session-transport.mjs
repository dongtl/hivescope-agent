// Test-only wire peer. It is never accepted as native capability evidence.
import { createInterface } from 'node:readline';
import {readFile} from 'node:fs/promises';
let sessionId, count = 0, pending;
const flags = new Set(process.argv.slice(2));
const send = (id, type, payload) => process.stdout.write(JSON.stringify({ v: 1, id, type, payload }) + '\n');
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, payload: p } = JSON.parse(line);
  if (p.op === 'open' || p.op === 'resume') {
    if (p.op === 'resume' && !flags.has('--resume-ok')) return send(id, 'error', { code: 'SESSION_MISSING', message: 'No native session' });
    sessionId = p.nativeSessionId;
    if(flags.has('--permissions')){
      const patch=JSON.parse(await readFile(p.options.patches[0],'utf8')),policy=patch.flatMap(x=>x.insert||[]).find(x=>x.id==='hivescope-native-policy').config;
      const response=await fetch(policy.url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+policy.token,'x-hive-policy':policy.policyToken},body:JSON.stringify({jsonrpc:'2.0',id:'catalog',method:'hive/native-policy',params:{op:'catalog',catalog:{options:['read-only','workspace-write','danger-full-access'].map(value=>({value,label:value}))}}})});
      if((await response.json()).error)throw Error('Fixture catalog rejected');
    }
    const version = p.op === 'resume' && flags.has('--changed-resume-version') ? 'changed' : 'test-only';
    const reply = () => send(id, 'response', { nativeSessionId: flags.has('--wrong-id') ? 'someone-else' : sessionId, sdkVersion: version, runtimeVersion: version, profile: flags.has('--wrong-profile') ? 'unsafe-profile' : flags.has('--permissions')?'sdk':'sdk-minimal', nativePid: Number([...flags].find(f => f.startsWith('--native-pid='))?.split('=')[1]) || process.pid });
    if (flags.has('--slow-open')) return setTimeout(reply, 40);
    return reply();
  }
  if(p.op==='permissions'){
    if(flags.delete('--reject-permissions-once'))return send(id,'error',{code:'FIXTURE_PERMISSION_FAILED',message:'permission fixture failure'});
    return send(id,'response',{verified:!flags.delete('--unverified-permissions-once'),preset:p.preset});
  }
  if (p.op === 'input') {
    if (p.input === 'exit') return process.exit(7);
    if (p.input === 'partial') return process.stdout.write('{"v":1', () => process.exit(8));
    if (p.input === 'malformed') return process.stdout.write('{bad-json}\n');
    if (p.input === 'block') { pending = id; return; }
    return send(id, 'response', { text: sessionId + ':' + (++count), finishReason: 'completed' });
  }
  if (p.op === 'cancel') { const state = pending ? 'interrupted' : 'already_idle'; if (pending) send(pending, 'error', { code: 'INTERRUPTED', message: 'Stopped' }); pending = null; if (flags.has('--slow-cancel')) return setTimeout(() => send(id, 'response', { state }), 100); return send(id, 'response', { state }); }
  if (p.op === 'close') { send(id, 'response', { confirmedNativeStop: true }); process.exit(0); }
});
