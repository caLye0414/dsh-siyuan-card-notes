/** Tiny helpers for exercising route handlers over a real localhost socket. */
import http from 'node:http'

/**
 * Start an HTTP server that forwards every request to `handler(req, res, peer)`.
 * `peer` may be a value or `() => value`, letting a test change the caller
 * identity without opening another port.
 */
export async function startHttpServer(handler, { peer, getPeer } = {}) {
  const server = http.createServer((req, res) => {
    const currentPeer = getPeer ? getPeer(req) : peer
    Promise.resolve(handler(req, res, currentPeer)).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' })
      if (!res.writableEnded) res.end('test handler threw')
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}

/**
 * Send one request to a localhost server. Returns the status, headers, raw text
 * and (when parseable) JSON. Never uses a pooled connection, so `close()` is
 * not held open by keep-alive.
 */
export function httpRequest(port, options = {}) {
  const {
    method = 'POST',
    path = '/',
    headers = {},
    body,
    rawBody,
    setContentLength = true,
  } = options
  const payload = rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body)
  const outgoing = { ...headers }
  if (payload !== undefined) {
    if (!Object.keys(outgoing).some((key) => key.toLowerCase() === 'content-type')) {
      outgoing['content-type'] = 'application/json'
    }
    if (setContentLength && !Object.keys(outgoing).some((key) => key.toLowerCase() === 'content-length')) {
      outgoing['content-length'] = String(Buffer.byteLength(payload))
    }
  }
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path, headers: outgoing, agent: false,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json
        try { json = JSON.parse(text) } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}
