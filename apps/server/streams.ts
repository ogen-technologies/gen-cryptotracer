import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ServerResponse } from 'node:http';

type Frame = { key: string; data: unknown; id?: number; activity?: { key: string; data: unknown } };
export function sharedStreams(api: FastifyInstance, period: number) {
  type Group = {
    clients: Set<ServerResponse>;
    load: () => Promise<Frame | undefined>;
    last?: Frame;
    timer?: NodeJS.Timeout;
    busy: boolean;
    tick: number;
    init: Promise<Frame | undefined>;
  };
  const groups = new Map<string, Group>(),
    removed = 'event: deleted\ndata: {}\n\n';
  const encode = (f: Frame, previous?: Frame) => {
    let body = f.key !== previous?.key
      ? (f.id !== undefined ? 'id: ' + f.id + '\n' : '') + 'data: ' + JSON.stringify(f.data) + '\n\n'
      : '';
    if (f.activity && f.activity.key !== previous?.activity?.key)
      body += 'event: activity\ndata: ' + JSON.stringify(f.activity.data) + '\n\n';
    return body;
  };
  function close(key: string, g: Group) {
    clearInterval(g.timer);
    if (groups.get(key) === g) groups.delete(key);
  }
  api.addHook('preClose', async () => {
    for (const [k, g] of groups) {
      close(k, g);
      for (const socket of g.clients) socket.end();
    }
  });
  return async (key: string, reply: FastifyReply, load: Group['load']) => {
    let g = groups.get(key);
    if (!g) {
      g = { clients: new Set(), load, busy: false, tick: 0, init: load() };
      groups.set(key, g);
    }
    const group = g;
    let first: Frame | undefined;
    try {
      first = group.last ?? (await group.init);
    } catch (e) {
      close(key, group);
      throw e;
    }
    reply.hijack();
    const out = reply.raw;
    out.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    if (!first) {
      out.end(removed);
      close(key, group);
      return;
    }
    group.last = first;
    group.clients.add(out);
    out.write(encode(first));
    out.once('close', () => {
      group.clients.delete(out);
      if (!group.clients.size) close(key, group);
    });
    if (group.timer) return;
    group.timer = setInterval(async () => {
      if (group.busy) return;
      group.busy = true;
      try {
        const value = await group.load();
        const body = (value && encode(value, group.last)) || (++group.tick % 12 === 0 ? ': keepalive\n\n' : '');
        group.last = value;
        for (const socket of group.clients) {
          if (!value) socket.end(removed);
          else if (socket.writableLength > 262144) socket.end();
          else if (body) socket.write(body);
        }
      } catch {
        for (const socket of group.clients) socket.end();
      } finally {
        group.busy = false;
      }
    }, period);
    group.timer.unref();
  };
}
