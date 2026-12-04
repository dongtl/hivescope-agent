import {pipeline} from 'node:stream/promises';
export async function downloadFile(req,res,blobs,item,verification){
 const controller=new AbortController(),abort=()=>{if(!res.writableFinished)controller.abort();};res.on('close',abort);
 try{
  const {size}=await blobs.verify(item.digest,{signal:controller.signal}),headers={'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(item.name||item.path.split('/').at(-1)),'X-Content-Type-Options':'nosniff','X-Hive-Verification':verification,'Cache-Control':'private, no-cache','Accept-Ranges':'bytes',ETag:'"'+item.digest+'"'};
  let offset=0,length=size,status=200;const raw=req.headers.range;
  if(raw&&(!req.headers['if-range']||req.headers['if-range']===headers.ETag)){
   const match=/^bytes=(\d*)-(\d*)$/.exec(raw);let start,end;
   if(match&&(match[1]||match[2])){if(!match[1]){const suffix=Number(match[2]);start=Math.max(0,size-suffix);end=size-1;if(suffix===0)start=size;}else{start=Number(match[1]);end=match[2]?Number(match[2]):size-1;}end=Math.min(end,size-1);}
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start){res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`,'Content-Length':0});res.end();return;}
   offset=start;length=end-start+1;status=206;headers['Content-Range']=`bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length']=length;res.writeHead(status,headers);if(req.method==='HEAD'){res.end();return;}
  await pipeline(await blobs.openStream(item.digest,{offset,length,signal:controller.signal}),res,{signal:controller.signal});
 }finally{res.off('close',abort);}
}
