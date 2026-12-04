import { backendOrigin } from './deployment.js';

export const healthTimeoutMs = backendOrigin ? 15_000 : 4_000;
export const callConnectTimeoutMs = backendOrigin ? 30_000 : 12_000;

export function apiUrl(path) {
  return new URL(path, backendOrigin || location.origin);
}

export function voiceSocketUrl() {
  const url = apiUrl('/live/ws');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}
