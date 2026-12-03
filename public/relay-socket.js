import { wsUrl } from './ws-url.js';

/**
 * A status socket that skips the tunnel when Relay offers its direct door
 * (direct-socket.ts).
 *
 * Through Cloudflare each socket's handshake takes about a second from
 * Taiwan, and a browser opens one socket to a host at a time: a new page's
 * five status sockets used to finish at 1, 2, 3, 4 and 5 s, the room's song
 * last. The direct door answers in a fraction of that.
 *
 * A network that blocks its port blocks it every time. A direct socket that
 * fails, or has not opened within DIRECT_OPEN_TIMEOUT_MS, is closed and
 * every later socket of this page uses the tunnel; the caller's own
 * reconnect takes it from there. A socket the page closes itself says nothing
 * about the network.
 */
export const DIRECT_OPEN_TIMEOUT_MS = 2_500;

let directFailed = false;

export function openRelaySocket() {
  const tunnelUrl = wsUrl();
  const url = directFailed ? tunnelUrl : wsUrl({ direct: true });
  const socket = new WebSocket(url);
  if (url === tunnelUrl) return socket;

  let opened = false;
  let closedByPage = false;
  const close = socket.close.bind(socket);
  socket.close = (...args) => {
    closedByPage = true;
    return close(...args);
  };
  const failed = () => {
    clearTimeout(timer);
    if (!opened && !closedByPage) directFailed = true;
  };
  const timer = setTimeout(() => {
    if (opened || closedByPage) return;
    directFailed = true;
    close();
  }, DIRECT_OPEN_TIMEOUT_MS);
  socket.addEventListener('open', () => {
    opened = true;
    clearTimeout(timer);
  });
  socket.addEventListener('error', failed);
  socket.addEventListener('close', failed);
  return socket;
}
