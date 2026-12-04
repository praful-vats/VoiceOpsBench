import { request } from 'node:http';
import { pipeline } from 'node:stream';

export function liveProxy(server, target, originAllowed) {
  const connections = new Set();

  server.on('upgrade', (incoming, client, head) => {
    if (!target || incoming.url !== '/live/ws' || !originAllowed(incoming, true) ||
        incoming.headers.upgrade?.toLowerCase() !== 'websocket' ||
        !/^[A-Za-z0-9+/]{22}==$/.test(incoming.headers['sec-websocket-key'] ?? '') ||
        incoming.headers['sec-websocket-version'] !== '13' || connections.size >= 4) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    connections.add(client);
    client.setTimeout(195_000, () => client.destroy());
    const upstream = request(new URL('/live/ws', target), {
      method: 'GET',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': incoming.headers['sec-websocket-key'], 'Sec-WebSocket-Version': '13',
      },
      timeout: 5000,
    });
    client.on('error', () => client.destroy());
    client.on('close', () => { connections.delete(client); upstream.destroy(); });
    upstream.on('timeout', () => upstream.destroy(new Error('Voice worker timed out')));
    upstream.on('error', () => client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'));
    upstream.on('response', (response) => {
      response.resume();
      client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    });
    upstream.on('upgrade', (response, voice, pending) => {
      if (client.destroyed) return voice.destroy();
      voice.setTimeout(195_000, () => voice.destroy());
      client.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Accept: ' + response.headers['sec-websocket-accept'] + '\r\n\r\n');
      if (head.length) voice.write(head);
      if (pending.length) client.write(pending);
      pipeline(client, voice, () => client.destroy());
      pipeline(voice, client, () => voice.destroy());
    });
    upstream.end();
  });

  return () => { for (const client of connections) client.destroy(); };
}
