import { ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fsError } from './fs_safe.mjs';

const ringLimit = 2097152;
const clientLimit = 524288;
const cursorPattern = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):(0|[1-9][0-9]*)$/;
const encode = (id, type, data) => Buffer.from('id: ' + id + '\nevent: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');

export function createEventStream({ heartbeatMs = 15000 } = {}) {
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1) throw fsError('ERR_INVALID_EVENT_OPTIONS');
  const epoch = randomUUID();
  const ring = [];
  const clients = new Set();
  let bytes = 0;
  let seq = 0;
  let closed = false;
  const cursor = () => epoch + ':' + seq;

  function send(client, frame) {
    if (!clients.has(client)) return;
    const { response } = client;
    const framing = !client.blocked && response instanceof ServerResponse && response.chunkedEncoding
      ? frame.length.toString(16).length + 4 : 0;
    if (client.bytes + response.writableLength + frame.length + framing > clientLimit) {
      client.detach(true);
      return;
    }
    if (client.blocked) {
      client.queue.push(frame);
      client.bytes += frame.length;
    } else {
      try {
        client.blocked = !response.write(frame);
        if (client.bytes + response.writableLength > clientLimit) client.detach(true);
      } catch { client.detach(true); }
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) send(client, Buffer.from(': heartbeat\n\n'));
  }, heartbeatMs);
  heartbeat.unref();

  function publish({ projectId, type, data }) {
    if (closed) return null;
    if (typeof type !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(type)) throw fsError('ERR_INVALID_EVENT_TYPE');
    const id = epoch + ':' + (seq + 1);
    const frame = encode(id, type, data);
    if (frame.length > clientLimit) throw fsError('ERR_SSE_EVENT_TOO_LARGE');
    seq++;
    ring.push({ seq, frame, projectId });
    bytes += frame.length;
    while (bytes > ringLimit) bytes -= ring.shift().frame.length;
    for (const client of clients) if (client.projectId === projectId) send(client, frame);
    return id;
  }

  function attach({ response, sessionId, projectId, lastEventId }) {
    if (closed) throw fsError('ERR_M32_NOT_CONFIGURED');
    const last = lastEventId === undefined ? null : cursorPattern.exec(lastEventId);
    if (lastEventId !== undefined && (!last || !Number.isSafeInteger(Number(last[2])))) throw fsError('ERR_INVALID_EVENT_CURSOR');
    const client = { response, sessionId, projectId, queue: [], bytes: 0, blocked: false, detach };
    function detach(destroy = false) {
      if (!clients.delete(client)) return;
      response.off('drain', drain);
      response.off('close', onEnd);
      response.off('error', onEnd);
      client.queue.length = 0;
      if (destroy) response.destroy();
      else if (!response.destroyed && !response.writableEnded) response.end();
    }
    const onEnd = () => detach();
    function drain() {
      client.blocked = false;
      while (!client.blocked && client.queue.length && clients.has(client)) {
        const frame = client.queue.shift();
        client.bytes -= frame.length;
        send(client, frame);
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff' });
    response.on('drain', drain);
    response.once('close', onEnd);
    response.once('error', onEnd);
    clients.add(client);
    response.flushHeaders?.();
    if (response.writableLength > clientLimit) {
      detach(true);
      return detach;
    }
    if (!last) send(client, encode(cursor(), 'cursor', { cursor: cursor() }));
    else if (last[1] !== epoch || Number(last[2]) < (ring[0]?.seq ?? seq + 1) - 1 || Number(last[2]) > seq) {
      send(client, encode(cursor(), 'resync-required', { cursor: cursor() }));
    } else {
      for (const item of ring) {
        if (item.seq > Number(last[2]) && item.projectId === projectId) send(client, item.frame);
      }
    }
    return detach;
  }

  function revokeSession(sessionId) {
    for (const client of clients) if (client.sessionId === sessionId) client.detach(true);
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const client of clients) client.detach(true);
    ring.length = 0;
  }
  return { publish, attach, revokeSession, close };
}
