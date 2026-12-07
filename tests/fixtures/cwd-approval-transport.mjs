// Test-only wire peer; never evidence of an installed native runtime.
import {createInterface} from 'node:readline';
import {readFile} from 'node:fs/promises';
let sessionId,policy,pending,call;
const send=(id,type,payload)=>process.stdout.write(JSON.stringify({v:1,id,type,payload})+'\n');
async function check(params){const r=await fetch(policy.url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+policy.token,'x-hive-policy':policy.policyToken},body:JSON.stringify({jsonrpc:'2.0',id:'fixture-policy',method:'hive/native-policy',params})});return r.json();}
createInterface({input:process.stdin}).on('line',async line=>{
 const {id,payload:p}=JSON.parse(line);
 if(p.op==='open'||p.op==='resume'){sessionId=p.nativeSessionId;policy=JSON.parse(await readFile(p.options.patches[0],'utf8')).flatMap(row=>row.insert||[]).find(row=>row.id==='hivescope-native-policy').config;await check({op:'catalog',catalog:{options:['workspace-write'].map(value=>({value,label:value}))}});send(id,'response',{nativeSessionId:sessionId,sdkVersion:'test-only',runtimeVersion:'test-only',profile:'sdk',nativePid:process.pid});}
 else if(p.op==='permissions')send(id,'response',{verified:true,preset:p.preset,workingDirectory:p.workingDirectory});
 else if(p.op==='input'){
  pending={id,...JSON.parse(p.input)};call={name:'write',callId:'cwd-bound-write',sessionId,args:{file_path:pending.path||'result.txt',content:'fixture'},requestId:p.requestId};await check({...call,op:'check',cwd:pending.before});send('approval-notice','approval_request',{rootSessionId:sessionId,sessionId,requestId:p.requestId,approvalId:'cwd-approval',callId:call.callId,toolName:call.name,arguments:call.args});
 }else if(p.op==='approval'){
  send(id,'response',{approvalId:p.approvalId,outcome:p.outcome,delivered:true});if(p.outcome==='allowed-once'){const result=await check({...call,op:'start',cwd:pending.after});if(!result.error)await check({...call,op:'finish',cwd:pending.after});send(pending.id,'response',{text:JSON.stringify({started:!result.error,code:result.error?.data?.code}),finishReason:'completed'});}else send(pending.id,'response',{text:'rejected',finishReason:'completed'});
 }else if(p.op==='close'){send(id,'response',{confirmedNativeStop:true,nativePid:process.pid});setTimeout(()=>process.exit(0),5);}
 else if(p.op==='cancel')send(id,'response',{state:'interrupted',confirmedNativeStop:true,pendingEffects:[]});
});
