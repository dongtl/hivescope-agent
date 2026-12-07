import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../../server/main.mjs';
import { ConversationService } from '../../server/conversations/service.mjs';
export async function conversationApp(t, { respond, capability = () => ({ ready: true, model: 'fixture', profile: 'fixture' }),config, attachmentOptions = {},adapterFactory:providedAdapterFactory,coreOptions={} } = {}) {
  const root = resolve('data/qa/conversation-tests'); await mkdir(root, { recursive: true }); const dataDir = await mkdtemp(join(root, 'case-'));
  const seen = [], sessions = []; let host;
  const adapterFactory = ({ toolHost }) => {
    host = toolHost;
    return { async openSession(ref) { const session = { ...ref, nativeSessionId: 'fixture-' + ref.activationId }; sessions.push(session); return session; }, async resume(ref) { sessions.push(ref); return ref; }, async checkpoint(ref) { return ref; }, async cancel() { return { state: 'interrupted', pendingEffects: [] }; }, async close() {}, async *sendInput({ session, requestId, input, signal }) {
      const value = JSON.parse(input); seen.push(value);
      const invoke = (tool, args, callId = 'call-' + requestId) => host.invoke({ ...session, requestId, tool, args, callId, signal });
      const text = await respond?.({ value, invoke, session, requestId, signal }) ?? '可以，我们先讨论。';
      yield { kind: 'message.completed', data: { text } };
    } };
  };
  const app = createApp({ dataDir, harness: false, conversationOptions: {config, adapterFactory:providedAdapterFactory?context=>providedAdapterFactory({...context,dataDir}):adapterFactory, capability, attachmentOptions }, coreOptions: { adapterFactory: () => ({ async openSession(ref) { return ref; }, async resume(ref) { return ref; }, async *sendInput() { yield { kind: 'message.completed', data: { text: 'fixture worker has not delivered' } }; }, async checkpoint(ref) { return ref; }, async cancel() { return { state: 'interrupted', pendingEffects: [] }; }, async close() {} }),...coreOptions } });
  t.after(async () => { await app.close(); if (dirname(dataDir) === root && dataDir.startsWith(join(root, 'case-'))) await rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  await app.ready; app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port, service = app.coordinator.conversations;
  if (!(service instanceof ConversationService)) throw Error('createApp must compose the persistent conversation service');
  const request = async (path, body, options = {}) => { const res = await fetch(base + path, { ...options, ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', ...options.headers }, body: JSON.stringify(body) }) }); return { res, data: await res.json() }; };
  const create = async (clientId = 'conversation-' + crypto.randomUUID()) => (await request('/api/conversations', { clientId })).data;
  return { app, service, runtime: app.coordinator.core, repository: app.coordinator.core.repository, request, create, base, dataDir, seen, sessions };
}
