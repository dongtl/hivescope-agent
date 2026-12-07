import {fail} from '../core/contracts.mjs';
import {capabilityChecker} from './capability.mjs';

/** Shared application boundary. Official runtime profiles and tools stay upstream. */
export function harnessBoundary({dataDir,config={},permissions,capability}={}){
 const effective={permissions:true,...config},permissionMode=permissions?.mode||'embedded';
 if(typeof effective.permissions!=='boolean'||!['conversation','embedded'].includes(permissionMode)||permissions?.provider&&permissionMode!=='embedded')fail('INVALID_HARNESS_CONFIGURATION','The Harness configuration or permission host is invalid.');
 const profile=effective.permissions?'sdk':'sdk-minimal',check=capability||capabilityChecker({dataDir,permissions:effective.permissions,model:effective.model,apiKey:effective.apiKey});
 return {config:effective,permissionMode,permissionProvider:permissions?.provider,profile,capability:check,
  readiness(options){const result=check(options);if(!result.ready)fail(result.code||'CAPABILITY_NOT_READY',result.issue);if(['sdk','sdk-minimal'].includes(result.profile)&&result.profile!==profile)fail('CAPABILITY_PROFILE_MISMATCH','The capability report does not match the configured Harness profile.');return result;},
  validateSession(session,report){
   if(!['sdk','sdk-minimal'].includes(report?.profile))return; // Explicit custom adapter/capability pairs own their non-native contract.
   if(session?.profile!==report.profile||['sdkVersion','runtimeVersion'].some(key=>report[key]!==undefined&&session?.[key]!==report[key]))fail('CAPABILITY_SESSION_MISMATCH','The opened Harness session does not match its verified profile and versions.');
  },
 };
}
