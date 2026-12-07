import {fail} from '../core/contracts.mjs';
import {Readable} from 'node:stream';

/** Pin verified artifacts of the selected work; every asynchronous use retains its revocation boundary. */
export function verifiedWorkContext(service,conversationId,message){
 const works=service.works(conversationId),requested=message.executionId||message.boundExecutionId||message.startedExecutionId;
 if(requested&&!works.some(s=>s.execution.id===requested))fail('SCOPE_DENIED');
 const selected=requested?works.filter(s=>s.execution.id===requested):!message.newWork&&works.length===1?works:[],materials=[],used=new Map();
 for(const s of selected){if(s.tasks.some(t=>t.contextRevoked))continue;for(const artifact of s.artifacts.filter(a=>a.verified&&a.status==='published'&&!a.workspaceDelta)){const ref={kind:'artifact',id:artifact.id,version:artifact.version,digest:artifact.digest};materials.push({kind:'work-result',executionId:s.execution.id,ref,name:artifact.path,outputPath:artifact.path,digest:artifact.digest,size:artifact.size,verified:true,path:'source/work/'+s.execution.id+'/'+artifact.id+'/v'+artifact.version+'/'+artifact.path});}}
 const byPath=new Map(materials.map(m=>[m.path,m]));
 function valid(m){service.workspace?.assertVisible('conversation',conversationId);service.workspace?.assertVisible('execution',m.executionId);const s=service.runtime.read(m.executionId);if(s.execution.conversationId!==conversationId)fail('SCOPE_DENIED');if(s.tasks.some(t=>t.contextRevoked))fail('CONTEXT_REVOKED');if(!s.artifactVersions.some(a=>a.artifactId===m.ref.id&&a.artifactVersion===m.ref.version&&a.digest===m.ref.digest&&a.verified&&a.status==='published'))fail('MATERIAL_NOT_FOUND');}
 const context={materials,provenance(path){const m=byPath.get(path);return m?{path:m.path,sourceRef:m.ref,executionId:m.executionId,verified:true}:{};},assertPath(path){const m=byPath.get(path);if(!m){if(path?.startsWith('source/work/'))fail('SCOPE_DENIED');return;}valid(m);used.set(path,m);},assertCurrent(){for(const m of used.values())valid(m);}};
 context.guardReader=reader=>({...reader,
  async readVirtualFile(args){context.assertPath(args.path);const result=await reader.readVirtualFile(args);context.assertPath(args.path);return result;},
  async readDocument(args){context.assertPath(args.path);const result=await reader.readDocument(args);context.assertPath(args.path);return result;},
  async openVirtualFile(path,options){context.assertPath(path);const descriptor=await reader.openVirtualFile(path,options);context.assertPath(path);if(!descriptor)return descriptor;return {...descriptor,open(options){return Readable.from((async function*(){let input;try{context.assertPath(path);input=await descriptor.open(options);context.assertPath(path);for await(const chunk of input){context.assertPath(path);yield chunk;}context.assertPath(path);}finally{input?.destroy?.();}})(),{objectMode:false});}};}
 });
 return context;
}
