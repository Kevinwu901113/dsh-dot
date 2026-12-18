// DSH 0.3 authenticates both HTTP and WebSocket routes before passing the caller's Peer.
// In 0.2 the route asks the connection service to check the request itself.
export function ownerRejection(connection, req, peer) {
  if (peer) return peer.principal?.kind === 'owner' ? undefined : 403;
  if (typeof connection?.requestRejection !== 'function') return 503;
  try { return connection.requestRejection(req); } catch { return 403; }
}

/**
 * Reject a request unless dsh recognises the caller as the signed-in owner. Returns true when the
 * response has been ended with 401/403 (or 503 while the connection service is missing).
 */
export function rejectUnlessOwner(connection, req, res, peer) {
  const rejection = ownerRejection(connection, req, peer);
  if (rejection === undefined) return false;
  res.writeHead(rejection, { 'cache-control': 'no-store' }).end();
  return true;
}

/** The URL a browser on this machine uses for a path on dsh's web server ('' when unknown yet). */
export function localUrl(webServer, path) {
  try { return `${webServer.getOrigin()}${path}`; } catch (error) { void error; return ''; }
}

/** The same path on a public origin the user configured (their own dsh exposure, e.g. tailscale serve). */
export function publicUrlOf(publicOrigin, path) {
  const base = String(publicOrigin ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}${path}` : undefined;
}
