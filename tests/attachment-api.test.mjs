import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { conversationApp } from './helpers/conversation-app.mjs';
import { bytesDigest } from '../server/artifacts/store.mjs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
const upload = (f, id, clientId, name, bytes) => f.service.uploadAttachment(id, { clientId, name, stream: Readable.from([bytes]) });
test('duplicate_upload_is_not_duplicated and changed bytes conflict while originals stay immutable', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id, bytes = Buffer.from('\uFEFFamount\n12\n30\n');
  const a = await upload(f, id, 'same-upload', '原始.csv', bytes), b = await upload(f, id, 'same-upload', '原始.csv', bytes);
  assert.equal(a.id, b.id); assert.equal(a.digest, bytesDigest(bytes)); assert.equal(f.service.snapshot(id).attachments.length, 1);
  await assert.rejects(upload(f, id, 'same-upload', '原始.csv', Buffer.from('changed')), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(await f.service.attachments.readOriginal(id, a.id), bytes);
});
test('aborted_upload_never_becomes_ready and reservation is released for retry', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  async function* interrupted() { yield Buffer.from('partial'); throw Error('connection aborted'); }
  await assert.rejects(f.service.uploadAttachment(id, { clientId: 'aborted-file', name: 'notes.txt', stream: Readable.from(interrupted()) }));
  assert.equal(f.service.snapshot(id).attachments.length, 0);
  assert.equal((await upload(f, id, 'aborted-file', 'notes.txt', Buffer.from('complete'))).parseStatus, 'ready');
});
test('concurrent_uploads_cannot_exceed_conversation_quota', async t => {
  const f = await conversationApp(t, { attachmentOptions: { maxFileBytes: 16, maxConversationBytes: 20 } }), c = await f.create(), id = c.conversation.id;
  let release, entered; const barrier = new Promise(r => { release = r; }), started = new Promise(r => { entered = r; });
  async function* slow() { entered(); await barrier; yield Buffer.alloc(15, 65); }
  const first = f.service.uploadAttachment(id, { clientId: 'slow-upload', name: 'a.txt', stream: Readable.from(slow()) }); await started;
  try { await assert.rejects(upload(f, id, 'second-upload', 'b.txt', Buffer.alloc(15, 66)), { code: 'ATTACHMENT_QUOTA' }); }
  finally { release(); await first; }
  assert.equal(f.service.snapshot(id).attachments.length, 1);
});
test('unsupported_attachment_is_not_claimed_readable and invalid UTF8 is a distinct parse failure', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  const pdf = await upload(f, id, 'unsupported-pdf', 'document.docx', Buffer.from('unsupported fixture'));
  const invalid = await upload(f, id, 'invalid-text', 'broken.csv', Buffer.from([0xff, 0xfe, 0xff]));
  assert.equal(pdf.parseStatus, 'unsupported'); assert.equal(invalid.parseStatus, 'failed');
  const readyEvents = f.repository.listEvents({ streamId: 'conversation:' + id, after: 0, limit: 500 }).filter(e => e.kind === 'attachment.ready');
  assert.equal(readyEvents.length, 0);
  await assert.rejects(f.service.sendMessage(id, { clientId: 'unreadable-send', text: 'read this', attachmentIds: [pdf.id] }), { code: 'ATTACHMENT_NOT_READY' });
  assert.equal(f.repository.list('execution').length, 0);
});

test('portable attachment storage preserves the original display name without exposing invalid paths', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  const a = await upload(f, id, 'reserved-name', 'CON:notes.txt', Buffer.from('original'));
  assert.equal(a.name, 'CON:notes.txt'); assert.ok(a.storageName); assert.ok(!a.storageName.includes(':'));
  await f.service.sendMessage(id, { clientId: 'read-reserved', text: '了解这个资料', attachmentIds: [a.id] }); await f.service.whenIdle(id);
  assert.equal(f.service.snapshot(id).messages.find(m => m.clientId === 'read-reserved').status, 'completed');
});
test('cross-conversation attachment access is denied and uploaded bytes use encoded filename metadata', async t => {
  const f = await conversationApp(t), a = await f.create(), b = await f.create(), aid = a.conversation.id, bid = b.conversation.id;
  const response = await fetch(f.base + '/api/conversations/' + aid + '/attachments?clientId=encoded-name', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('资料 表.csv') }, body: 'amount\n42\n' });
  assert.equal(response.status, 201); const file = await response.json(); assert.equal(file.name, '资料 表.csv');
  await assert.rejects(f.service.attachments.readOriginal(bid, file.id), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.service.sendMessage(bid, { clientId: 'foreign-file', text: 'read', attachmentIds: [file.id] }), { code: 'SCOPE_DENIED' });
});

test('graceful shutdown cancels inflight upload before closing the authoritative store', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  const input = new Readable({ read() {} }); input.push(Buffer.from('partial'));
  const pending = f.service.uploadAttachment(id, { clientId: 'close-upload', name: 'still.txt', stream: input }); const outcome = pending.then(() => 'ready', error => error.code || 'interrupted');
  try {
    await f.app.close();
    assert.notEqual(await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('stuck'), 250))]), 'stuck');
    const db = new DatabaseSync(join(f.dataDir, 'hive.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare("SELECT COUNT(*) n FROM core_entities WHERE kind='attachment'").get().n, 0); const row = db.prepare("SELECT body FROM core_entities WHERE kind='upload'").get(); assert.equal(JSON.parse(row.body).state, 'failed'); }
    finally { db.close(); }
  } finally { input.destroy(); await outcome; }
});
