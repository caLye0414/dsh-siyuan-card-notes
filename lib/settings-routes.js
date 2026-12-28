/**
 * Owner-only same-origin routes used by the settings card on the Plugins page.
 * They expose configuration, never the stored API token.
 */
import { ConfigValidationError } from './config-store.js'

export const API_BASE = '/api/siyuan-card-notes-1f6d8e2a'
export const REQUIRED_HEADER = 'x-dsh-siyuan-notes'
const MAX_BODY_BYTES = 32 * 1024

class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        settled = true
        reject(new HttpError(413, 'payload_too_large', '请求内容过大。'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
}

async function readJsonBody(req) {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(413, 'payload_too_large', '请求内容过大。')
  }
  const raw = await readBody(req, MAX_BODY_BYTES)
  if (raw.length === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new HttpError(400, 'invalid_json', '请求内容不是有效 JSON。')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_request', '请求内容必须是 JSON 对象。')
  }
  return parsed
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function errorPayload(error) {
  if (error instanceof HttpError) return { status: error.status, error: { code: error.code, message: error.message } }
  if (error instanceof ConfigValidationError) {
    return { status: 400, error: { code: error.code, message: error.message } }
  }
  if (error && typeof error.code === 'string' && typeof error.message === 'string') {
    const details = {}
    if (error.data && typeof error.data === 'object' && typeof error.data.reason === 'string') {
      details.reason = error.data.reason
    }
    return { status: 502, error: { code: error.code, message: error.message, ...details } }
  }
  return { status: 500, error: { code: 'internal_error', message: '插件内部处理失败，请稍后重试。' } }
}

/** Build the handler; exported separately so route behavior can be tested without DSH. */
export function createSettingsHandler({ store, notes }) {
  return async function siyuanNotesSettingsHandler(req, res, peer) {
    try {
      if (!peer || peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '只有本机 DSH 所有者可以修改此插件的设置。' } })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '仅支持 POST 请求。' } })
        return
      }
      if (req.headers[REQUIRED_HEADER] !== '1') {
        sendJson(res, 400, { ok: false, error: { code: 'bad_client_header', message: '缺少插件请求标识。' } })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      if (!pathname.startsWith(`${API_BASE}/`)) {
        sendJson(res, 404, { ok: false, error: { code: 'not_found', message: '未知操作。' } })
        return
      }
      const action = pathname.slice(API_BASE.length + 1)

      if (action === 'config/get') {
        await readJsonBody(req)
        sendJson(res, 200, { ok: true, config: store.getSummary() })
        return
      }
      if (action === 'config/save') {
        const body = await readJsonBody(req)
        const config = store.update({
          ...(Object.hasOwn(body, 'baseUrl') ? { baseUrl: body.baseUrl } : {}),
          ...(Object.hasOwn(body, 'defaultDestination') ? { defaultDestination: body.defaultDestination } : {}),
          ...(Object.hasOwn(body, 'titleTemplate') ? { titleTemplate: body.titleTemplate } : {}),
          ...(Object.hasOwn(body, 'vocabulary') ? { vocabulary: body.vocabulary } : {}),
          ...(Object.hasOwn(body, 'apiToken') ? { apiToken: body.apiToken } : {}),
          ...(Object.hasOwn(body, 'clearToken') ? { clearToken: body.clearToken } : {}),
        })
        sendJson(res, 200, { ok: true, config })
        return
      }
      if (action === 'check') {
        await readJsonBody(req)
        try {
          const check = await notes.checkConnection({})
          sendJson(res, 200, { ok: true, check })
        } catch (error) {
          const details = {}
          if (error && error.data && typeof error.data.reason === 'string') details.reason = error.data.reason
          sendJson(res, 200, {
            ok: true,
            check: {
              connected: false,
              error: {
                code: error?.code ?? 'connection_failed',
                message: error?.message ?? '无法连接思源。',
                ...details,
              },
            },
          })
        }
        return
      }
      sendJson(res, 404, { ok: false, error: { code: 'not_found', message: '未知操作。' } })
    } catch (error) {
      const { status, error: payload } = errorPayload(error)
      sendJson(res, status, { ok: false, error: payload })
    }
  }
}
