/** Public Cordis hooks for HiveScope-owned tools; upstream tools stay intact. */
export const inject = ['tools', 'permissionPresets', 'workingDirectory','sandboxPolicy'];

export function hiveApprovalRequired(name, preset) {
  return name === 'mcp__hive__terminal_run' && preset !== 'danger-full-access'
    || name === 'mcp__hive__file_write' && preset === 'read-only';
}

export function apply(ctx, config) {
  const writableRoots=new WeakMap();
  // This is the activation-owned HTTP server created by createMcpHost, never
  // a provider URL. Reject non-loopback addresses and every redirect.
  const local = new URL(config.url);
  if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || !local.port
    || local.pathname !== '/mcp' || local.username || local.password || local.search || local.hash) {
    throw Error('HiveScope policy transport requires its activation-owned loopback MCP endpoint');
  }
  const request = async (params) => {
    const response = await fetch(local, {
      method: 'POST', redirect: 'error', credentials: 'omit',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token, 'X-Hive-Policy': config.policyToken},
      body: JSON.stringify({jsonrpc: '2.0', id: params.callId + ':' + params.op, method: 'hive/native-policy', params}),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok || result.error || result.result?.accepted !== true) throw Error('HiveScope execution authority is no longer current'+(/^[A-Z_]{1,80}$/.test(result.error?.data?.code||'')?': '+result.error.data.code:''));
    return result.result;
  };
  const publishCatalog = () => request({op:'catalog',callId:'permission-catalog',catalog:ctx.permissionPresets.catalog()});
  ctx.on('permission-presets/catalog-changed', publishCatalog);
  ctx.on('tools/pre-execute', async (exec, next) => {
    const prior = await next();
    if (!['allow','ask'].includes(prior.kind) || !exec.agent) return prior;
    const checked = await request({op:'check',name:exec.name,callId:exec.callId,args:exec.arguments,sessionId:exec.agent.session.id,cwd:ctx.workingDirectory.get(exec.agent.session)});
    const {writableRoots:roots=[],preset:ownerPreset,...decision}=checked.decision||{kind:'allow'};
    if(decision.kind!=='allow')return decision;
    let registered=writableRoots.get(exec.agent.session);if(!registered){registered=new Set();writableRoots.set(exec.agent.session,registered);}
    for(const root of roots)if(!registered.has(root)){ctx.sandboxPolicy.registerWritableRoot(exec.agent.session,root);registered.add(root);}
    if(prior.kind==='ask')return prior;
    const preset = ownerPreset||ctx.permissionPresets.current(exec.agent.session);
    if (!hiveApprovalRequired(exec.name, preset)) return prior;
    return {kind: 'ask', reason: exec.name === 'mcp__hive__terminal_run'
      ? 'This HiveScope command uses the OS user account outside the native sandbox. Allow this command once?'
      : 'The current session is read-only. Allow this specific HiveScope file write once?'};
  });
  ctx.on('tools/execute', async (exec, next) => {
    const identity = {name: exec.name, callId: exec.callId, args: exec.arguments,...(exec.agent?{sessionId:exec.agent.session.id,cwd:ctx.workingDirectory.get(exec.agent.session)}:{})};
    await request({...identity, op: 'start'});
    try {
      const result = await next();
      const value=result.value,summary={};
      for(const key of ['kind','jobId','status','exitCode','aborted','timedOut'])if(['string','number','boolean'].includes(typeof value?.[key]))summary[key]=value[key];
      if(['job_output','job_kill'].includes(exec.name)&&value?.job){if(typeof value.job.id==='string')summary.jobId=value.job.id;if(typeof value.job.status==='string')summary.status=value.job.status;}
      if(typeof result.error?.info?.code==='string')summary.errorCode=result.error.info.code;
      await request({...identity, op: 'finish', failed: result.isError === true,summary});
      return result;
    } catch (error) {
      await request({...identity, op: 'unknown'}).catch(() => {});
      throw error;
    }
  });
  return publishCatalog();
}
