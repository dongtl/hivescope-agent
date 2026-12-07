import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {createRequire} from 'node:module';
import { harnessPython } from '../harness.mjs';
import { buildScopedPatch,scopedToolDefinitions } from './mcp.mjs';
import { makeCapabilityReport } from './gates.mjs';
const require=createRequire(import.meta.url);
const patchParserFingerprint=()=>({version:JSON.parse(readFileSync(require.resolve('@deepseek-ai/dsh-fs-patch/package.json'),'utf8')).version,sourceDigest:createHash('sha256').update(readFileSync(require.resolve('@deepseek-ai/dsh-fs-patch'))).digest('hex')});
export const scopedPolicyDigest = ({toolDefinitions=scopedToolDefinitions(),permissions=false}={}) => createHash('sha256').update(JSON.stringify({patch:buildScopedPatch({ url: 'activation-bound', token: 'activation-bound',...(permissions?{permissions:true,policyToken:'activation-bound',policyPlugin:'hivescope-native-policy',sessionRoot:'activation-session-root'}:{}) }),toolDefinitions,...(permissions?{patchParser:patchParserFingerprint(),extensions:['./native-policy.mjs','../permissions/native-scope.mjs','./request-proxy.mjs'].map(path=>createHash('sha256').update(readFileSync(new URL(path,import.meta.url))).digest('hex'))}:{})})).digest('hex');
export function evaluateCapability({ configured, installed, model, policyDigest, report,permissions=false }) {
  const blocked = (code, issue) => ({ ready: false, model, code, issue });
  if (!configured) return blocked('MODEL_NOT_CONFIGURED', '模型尚未连接，请检查服务端配置。');
  if (!installed?.sdkVersion || installed.sdkVersion !== installed.runtimeVersion || installed.profile !== (permissions?'sdk':'sdk-minimal')) return blocked('CAPABILITY_NOT_READY', '模型执行环境尚未就绪。');
  const configuration = { ...installed, model, policyDigest };
  if (!report?.passed || !report.configuration || !Array.isArray(report.gates) || report.gates.some(g=>!g||typeof g!=='object') || Object.entries(configuration).some(([key, value]) => report.configuration?.[key] !== value) || !makeCapabilityReport(report).passed) return blocked('CAPABILITY_NOT_READY', '当前模型环境尚未通过工具、中断与恢复验证。');
  return { ready: true, model, ...installed, policyDigest, code: null, issue: null };
}
export function capabilityChecker({ dataDir, reportPath = process.env.HIVE_CAPABILITY_REPORT || join(dataDir, 'harness-capabilities.json'),permissions=true,model:configuredModel,apiKey }) {
  let installed;
  return ({ refresh = false } = {}) => {
    const model = configuredModel || process.env.HIVE_MODEL || 'deepseek-v4-flash', configured = Boolean((apiKey||process.env.DEEPSEEK_API_KEY)?.trim());
    if (configured && (!installed || refresh)) {
      installed = undefined;
      const result = spawnSync(harnessPython(), ['-B', '-c', 'import json; from importlib.metadata import version; print(json.dumps({"sdkVersion":version("deepseek-harness-sdk"),"runtimeVersion":version("deepseek-harness-runtime-bin"),"profile":"sdk-minimal"}))'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      try { installed = {...JSON.parse(result.stdout),profile:permissions?'sdk':'sdk-minimal'}; } catch {}
    }
    let report; try { report = JSON.parse(readFileSync(reportPath, 'utf8')); } catch {}
    return evaluateCapability({ configured, installed, model, policyDigest: scopedPolicyDigest({permissions}), report,permissions });
  };
}
