import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Probe-only relay: counts real model requests, blocks unsafe inventories and never records credentials. */
export async function createModelProxy({ upstreamBaseURL, maxRequests, onLimit = () => {},allowNativeInventory=false,ledger }) {
  const targetBase = new URL(upstreamBaseURL);
  if (!['http:', 'https:'].includes(targetBase.protocol) || targetBase.username || targetBase.password || targetBase.search || targetBase.hash || !Number.isSafeInteger(maxRequests) || maxRequests < 1) throw Error('Invalid model relay configuration');
  const requests = [], controllers = new Set();
  let limited = false;
  const server = http.createServer(async (req, res) => {
    const error = (status, message) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message } })); };
    let record;
    try {
      const incoming = new URL(req.url, 'http://localhost');
      if (req.method !== 'POST' || !incoming.pathname.endsWith('/messages') || incoming.search) return error(404, 'Model messages only');
      let bytes = 0; const chunks = [];
      for await (const chunk of req) { bytes += chunk.length; if (bytes > 4194304) return error(413, 'Model input too large'); chunks.push(chunk); }
      const body = Buffer.concat(chunks);
      const input = JSON.parse(body.toString('utf8'));
      if (input.tools?.some((tool) => typeof tool.name !== 'string' || !allowNativeInventory&&!tool.name.startsWith('mcp__hive__'))) return error(403, 'Unexpected native tool inventory');
      if (requests.length >= maxRequests) { error(429, 'Live probe model budget exhausted'); if (!limited) { limited = true; queueMicrotask(onLimit); } return; }
      record = { index: requests.length + 1, model: input.model, toolNames: (input.tools ?? []).map((tool) => tool.name), inputDigest: createHash('sha256').update(body).digest('hex'), startedAt: Date.now(), status: null, finishedAt: null };
      if(ledger){try{const admitted=await ledger.admit(record);record.id=admitted.id;record.index=admitted.index;}catch(cause){record=undefined;error(cause.code==='MODEL_BUDGET_EXHAUSTED'?429:503,'Durable model admission refused');if(!limited){limited=true;queueMicrotask(onLimit);}return;}}
      requests.push(record);
      const destination = new URL(targetBase);
      destination.pathname = targetBase.pathname.replace(/\/$/, '') + incoming.pathname;
      const headers = {};
      for (const name of ['content-type', 'x-api-key', 'authorization', 'anthropic-version', 'anthropic-beta']) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
      const controller = new AbortController(); controllers.add(controller);
      res.once('close', () => { if (!res.writableEnded) controller.abort(); });
      try {
        const response = await fetch(destination, { method: 'POST', headers, body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]), redirect: 'error' });
        record.status = response.status;
        res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' });
        if (response.body) await pipeline(Readable.fromWeb(response.body), res); else res.end();
      } finally { controllers.delete(controller); }
    } catch {
      if (!res.destroyed && !res.headersSent) error(502, 'Configured model upstream failed'); else if (!res.destroyed) res.destroy();
    } finally { if (record) {record.finishedAt = Date.now();if(ledger)await ledger.settle(record.id,record);} }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + server.address().port, requests, get budgetHit() { return limited; }, async close() { for (const controller of controllers) controller.abort(); await new Promise((done) => { server.close(done); server.closeAllConnections(); }); } };
}
