import { createConnection } from 'node:net';
import { ContractError, check } from './contracts.mjs';

function encode(parts) {
  return '*' + parts.length + '\r\n' + parts.map((part) =>
    '$' + Buffer.byteLength(part) + '\r\n' + part + '\r\n').join('');
}

function response(connection, commands) {
  const requests = [['AUTH', connection.password], ...commands];
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: connection.port });
    let input = Buffer.alloc(0);
    const values = [];
    const timer = setTimeout(() => fail('Redis operation timed out.'), 3000);
    function fail(message) {
      clearTimeout(timer);
      socket.destroy();
      reject(new ContractError('redis_error', message));
    }
    socket.on('error', (error) => fail('Redis connection failed (' + error.code + ').'));
    socket.on('end', () => {
      if (values.length < requests.length) fail('Redis closed before completing the operation.');
    });
    socket.on('connect', () => socket.write(requests.map(encode).join('')));
    socket.on('data', (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (input.length > 1_000_000) return fail('Redis response exceeded the expected bound.');
      while (values.length < requests.length) {
        const separator = input.indexOf('\r\n');
        if (separator < 0) return;
        const line = input.subarray(1, separator).toString('utf8');
        const kind = String.fromCharCode(input[0]);
        let consumed = separator + 2;
        if (kind === '-') return fail('Redis rejected a scoped session operation.');
        let result = line;
        if (kind === '$') {
          const size = Number(line);
          if (!Number.isSafeInteger(size) || size < -1 || size > 8192) return fail('Invalid Redis bulk response.');
          if (size === -1) result = null;
          else {
            if (input.length < consumed + size + 2) return;
            result = input.subarray(consumed, consumed + size).toString('utf8');
            consumed += size + 2;
          }
        } else if (kind !== '+' && kind !== ':') {
          return fail('Unsupported Redis response.');
        }
        values.push(result);
        input = input.subarray(consumed);
      }
      clearTimeout(timer);
      socket.end();
      resolve(values.slice(1));
    });
  });
}

export function liveSessions(connection, namespace) {
  check(/^vob_[0-9a-f]{32}$/.test(namespace), 'invalid_scope', 'Invalid cache namespace.');
  function key({ tenant, session_id }) {
    check(/^tenant-[01]$/.test(tenant) && /^session-\d{2}$/.test(session_id),
      'invalid_scope', 'Invalid live session identity.');
    return 'voiceopsbench:' + namespace + ':' + tenant + ':' + session_id;
  }
  return {
    async write(sessions) {
      if (sessions.length) await response(connection, sessions.map((session) =>
        ['SET', key(session), JSON.stringify(session), 'PX', '900000']));
    },
    async preserve(sessions, expectedSequence) {
      const values = await response(connection, sessions.map((session) => ['GET', key(session)]));
      return values.every((value, index) => {
        if (value === null) return false;
        const row = JSON.parse(value);
        const id = sessions[index];
        return row.status === 'active' && row.last_sequence === expectedSequence &&
          row.tenant === id.tenant && row.session_id === id.session_id && row.call_id === id.call_id;
      });
    },
    async list(sessions) {
      if (!sessions.length) return [];
      return (await response(connection, sessions.map((session) => ['GET', key(session)])))
        .filter((value) => value !== null).map((value) => JSON.parse(value));
    },
    async cleanup(sessions) {
      if (sessions.length) await response(connection, sessions.map((session) => ['DEL', key(session)]));
    },
  };
}

