import { randomUUID } from 'node:crypto';
import { digest, fail, stream } from '../core/contracts.mjs';
const kinds = { connections:'connection',messages: 'message', attachments: 'attachment', uploads: 'upload', toolReceipts: 'conversationToolReceipt', questions: 'question', approvals:'approval',permissionChanges:'permissionChange' };
export const id = prefix => prefix + '_' + randomUUID();
export function clientIdentity(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,90}$/.test(value)) fail('INVALID_COMMAND', '请提供有效操作编号');
  return value;
}
export class ConversationPersistence {
  constructor(repository) { this.repository = repository; }
  load(conversationId) {
    const value = this.repository.loadConversation(conversationId); if (!value) fail('CONVERSATION_NOT_FOUND', '对话不存在');
    const s = stream('conversation', conversationId);
    return { ...value, scope: this.repository.entity(s, 'scope', value.conversation.scopeId), ...Object.fromEntries(Object.entries(kinds).filter(([key]) => !['messages', 'attachments'].includes(key)).map(([key, kind]) => [key, this.repository.entities(s, kind)])) };
  }
  mutate(conversationId, kind, mutate, options = {}) {
    const before = this.load(conversationId), next = structuredClone(before), s = stream('conversation', conversationId);
    const commandId = options.commandId || id('conversation_command'), actor = options.actor || { kind: 'system', id: 'conversation-service', scopeId: before.conversation.scopeId };
    const requestDigest = options.requestDigest || digest({ kind, commandId });
    const prior = this.repository.receipt(actor.scopeId, commandId, requestDigest); if (prior) return prior;
    const events = [], emit = (eventKind, data) => events.push({ streamId: s, kind: eventKind, actor, data, timestamp: Date.now() });
    const result = mutate(next, emit);
    if (!events.length) emit(kind, {});
    next.conversation.updatedAt = Date.now();
    const oldRows = [['conversation', before.conversation], ['scope', before.scope], ...Object.entries(kinds).flatMap(([key, entityKind]) => before[key].map(body => [entityKind, body]))];
    const rows = [['conversation', next.conversation], ['scope', next.scope], ...Object.entries(kinds).flatMap(([key, entityKind]) => next[key].map(body => [entityKind, body]))];
    const previous = new Map(oldRows.filter(([, body]) => body).map(([entityKind, body]) => [entityKind + ':' + body.id, body]));
    const current = new Map(rows.filter(([, body]) => body).map(([entityKind, body]) => [entityKind + ':' + body.id, [entityKind, body]]));
    const changes = [];
    for (const [key, [entityKind, body]] of current) {
      const old = previous.get(key);
      if (JSON.stringify(old) !== JSON.stringify(body)) changes.push({ streamId: s, kind: entityKind, id: body.id, version: (old?.version || 0) + 1, body });
    }
    for (const [key, old] of previous) if (!current.has(key)) changes.push({ streamId: s, kind: key.slice(0, key.indexOf(':')), id: old.id, version: old.version + 1, body: null });
    return this.repository.commit({ scopeId: actor.scopeId, commandId, requestDigest, expected: { [s]: before.headSeq }, changes, events, result });
  }
}
