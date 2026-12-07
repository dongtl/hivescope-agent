import {sameRef,validateRefs} from '../core/scopes.mjs';
import { digest, required, fail } from '../core/contracts.mjs';
export class VerifierRegistry {
  constructor() { this.definitions = new Map(); }
  register(definition) {
    required(definition.id, 'verifier id'); required(definition.version, 'verifier version');
    if (typeof definition.verify !== 'function' || typeof definition.supports !== 'function') fail('INVALID_VERIFIER');
    for(const hook of ['normalizeAcceptance','materialRefs'])if(definition[hook]!==undefined&&typeof definition[hook]!=='function')fail('INVALID_VERIFIER');
    this.definitions.set(definition.id, Object.freeze({ ...definition })); return this;
  }
  get(id) { return this.definitions.get(id); }
  conversationOptions(){
    return [...this.definitions.values()].filter(d=>d.conversationSpec&&(['workspace-tests','csv-summary'].includes(d.id)||typeof d.normalizeAcceptance==='function'&&typeof d.materialRefs==='function')).map(d=>({...structuredClone(d.conversationSpec),verifierId:d.id}));
  }
  normalizeConversation(value,{inputs=[],normalizeBuiltin}={}){
    if(value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)))fail('INVALID_ACCEPTANCE','The acceptance contract must be an object');
    const source=structuredClone(value||{}),aliases={human:'human',draft:'draft','node-tests':'workspace-tests','project-tests':'workspace-tests','csv-summary':'csv-summary'};
    for(const key of ['kind','verifierId'])if(source[key]!==undefined&&(typeof source[key]!=='string'||!source[key]))fail('INVALID_ACCEPTANCE','The acceptance selector must be a nonempty string');
    let kindId;
    if(source.kind){
      const matches=[...this.definitions.values()].filter(d=>d.conversationSpec?.kind===source.kind);
      kindId=aliases[source.kind]||(matches.length===1?matches[0].id:this.get(source.kind)?.id);
      if(!kindId)fail('UNKNOWN_VERIFIER','The requested verifier is not registered');
    }
    const id=source.verifierId||kindId||(source.workspaceRef?'workspace-tests':'human');
    if(kindId&&source.verifierId&&kindId!==source.verifierId)fail('ACCEPTANCE_CONFLICT','The acceptance selectors name different verifiers');
    const definition=this.get(id),builtin=['human','draft','workspace-tests','csv-summary'].includes(id);
    if(!['human','draft'].includes(id)){if(!definition)fail('UNKNOWN_VERIFIER','The requested verifier is not registered');if(!definition.conversationSpec)fail('VERIFIER_NOT_CHAT_SELECTABLE','This verifier is available only through the core API');if(!builtin&&(typeof definition.normalizeAcceptance!=='function'||typeof definition.materialRefs!=='function'))fail('VERIFIER_CONTRACT_NOT_CONFIGURED','The verifier requires synchronous normalization and material reference declarations');}
    validateRefs(inputs);const pinned=structuredClone(inputs),resolveInput=ref=>{
      if(typeof ref!=='string'){try{validateRefs([ref]);}catch{fail('SCOPE_DENIED','Verifier sources must be exact pinned inputs');}}
      const matches=typeof ref==='string'?pinned.filter(input=>input.id===ref):pinned.filter(input=>sameRef(input,ref));
      if(matches.length!==1)fail('SCOPE_DENIED','Verifier sources must be exact pinned inputs');return structuredClone(matches[0]);
    };
    let normalized=definition?.normalizeAcceptance?definition.normalizeAcceptance(source,{inputs:structuredClone(pinned),resolveInput}):normalizeBuiltin?.(id,source,resolveInput);
    if(normalized&&typeof normalized.then==='function'){void Promise.resolve(normalized).catch(()=>{});fail('INVALID_ACCEPTANCE','Verifier normalization must complete synchronously');}
    if(!normalized||typeof normalized!=='object'||Array.isArray(normalized)||(id==='draft'?normalized.kind!=='draft':normalized.verifierId!==id))fail('INVALID_ACCEPTANCE','Verifier normalization returned a different contract identity');
    if(normalized.kind!==undefined){const returnedKind=aliases[normalized.kind]||(normalized.kind===id||definition?.conversationSpec?.kind===normalized.kind?id:null);if(returnedKind!==id)fail('INVALID_ACCEPTANCE','Verifier normalization returned a different contract identity');}
    let serialized;try{serialized=JSON.stringify(normalized,(_key,entry)=>{if(['function','symbol','bigint'].includes(typeof entry)||typeof entry==='number'&&!Number.isFinite(entry))fail('INVALID_ACCEPTANCE');return entry;});normalized=JSON.parse(serialized);}catch(error){if(error.code==='INVALID_ACCEPTANCE')throw error;fail('INVALID_ACCEPTANCE','Verifier normalization must return JSON data');}
    const selected=definition?.materialRefs?.(normalized)||[];if(!Array.isArray(selected)){if(selected&&typeof selected.then==='function')void Promise.resolve(selected).catch(()=>{});fail('INVALID_ACCEPTANCE','Verifier material references must be returned synchronously');}
    const refs=[...(normalized.sourceRef?[normalized.sourceRef]:[]),...selected];validateRefs(refs);
    if(refs.some(ref=>!pinned.some(input=>sameRef(input,ref))))fail('SCOPE_DENIED','Verifier sources must be exact pinned inputs');
    return normalized;
  }
  async fingerprint(id) {
    const d = this.get(id); if (!d) return null;
    return digest({ id: d.id, version: d.version, definition: d.fingerprint ? await d.fingerprint() : String(d.verify),...(d.normalizeAcceptance?{conversationContract:{normalize:String(d.normalizeAcceptance),materialRefs:String(d.materialRefs),supports:String(d.supports),spec:d.conversationSpec}}:{}) });
  }
}
