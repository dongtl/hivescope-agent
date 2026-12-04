import {readJson,sendJson} from './core.mjs';
export async function handleFileRequest({req,res,url,coordinator}){
 if(url.pathname!=='/api/settings/files')return false;
 try{
  if(req.method==='GET'){sendJson(res,200,{...coordinator.filePolicy.snapshot(),storage:await coordinator.fileTransfers.stats()});return true;}
  if(req.method==='POST'){await coordinator.ready;const result=await coordinator.filePolicy.save(await readJson(req));sendJson(res,200,{...result,storage:await coordinator.fileTransfers.stats()});return true;}
  sendJson(res,405,{error:'存储设置只支持读取和保存'});
 }catch(e){sendJson(res,['POLICY_CHANGED','IDEMPOTENCY_CONFLICT'].includes(e.code)?409:e.code==='RUNTIME_CLOSING'?503:400,{code:e.code||'INVALID_FILE_POLICY',error:e.code?e.message:'存储设置无法保存'});}return true;
}
