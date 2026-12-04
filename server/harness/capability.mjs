import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { harnessPython } from '../harness.mjs';
import { buildScopedPatch } from './mcp.mjs';
import { makeCapabilityReport } from './gates.mjs';
export const scopedPolicyDigest = () => createHash('sha256').update(JSON.stringify(buildScopedPatch({ url: 'activation-bound', token: 'activation-bound' }))).digest('hex');
export function evaluateCapability({ configured, installed, model, policyDigest, report }) {
  const blocked = (code, issue) => ({ ready: false, model, code, issue });
  if (!configured) return blocked('MODEL_NOT_CONFIGURED', '模型尚未连接，请检查服务端配置。');
  if (!installed?.sdkVersion || installed.sdkVersion !== installed.runtimeVersion || installed.profile !== 'sdk-minimal') return blocked('CAPABILITY_NOT_READY', '模型执行环境尚未就绪。');
  const configuration = { ...installed, model, policyDigest };
  if (!report?.passed || !report.configuration || !Array.isArray(report.gates) || report.gates.some(g=>!g||typeof g!=='object') || Object.entries(configuration).some(([key, value]) => report.configuration?.[key] !== value) || !makeCapabilityReport(report).passed) return blocked('CAPABILITY_NOT_READY', '当前模型环境尚未通过工具、中断与恢复验证。');
  return { ready: true, model, ...installed, policyDigest, code: null, issue: null };
}
export function capabilityChecker({ dataDir, reportPath = process.env.HIVE_CAPABILITY_REPORT || join(dataDir, 'harness-capabilities.json') }) {
  let installed;
  return ({ refresh = false } = {}) => {
    const model = process.env.HIVE_MODEL || 'deepseek-v4-flash', configured = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
    if (configured && (!installed || refresh)) {
      installed = undefined;
      const result = spawnSync(harnessPython(), ['-B', '-c', 'import json; from importlib.metadata import version; print(json.dumps({"sdkVersion":version("deepseek-harness-sdk"),"runtimeVersion":version("deepseek-harness-runtime-bin"),"profile":"sdk-minimal"}))'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      try { installed = JSON.parse(result.stdout); } catch {}
    }
    let report; try { report = JSON.parse(readFileSync(reportPath, 'utf8')); } catch {}
    return evaluateCapability({ configured, installed, model, policyDigest: scopedPolicyDigest(), report });
  };
}
