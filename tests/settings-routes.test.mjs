import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ConfigStore } from '../lib/config-store.js'
import { DEFAULT_TITLE_TEMPLATE, DEFAULT_VOCABULARY } from '../lib/card-options.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import { API_BASE, REQUIRED_HEADER, createSettingsHandler } from '../lib/settings-routes.js'
import { httpRequest, startHttpServer } from './helpers/http.mjs'

const OWNER = Object.freeze({ principal: { kind: 'owner' } })
const CARD_DEFAULTS = () => ({
  titleTemplate: DEFAULT_TITLE_TEMPLATE,
  vocabulary: structuredClone(DEFAULT_VOCABULARY),
})
const SECRET = 'super-secret-token-XYZ'
const CHECK_AREA = Object.freeze({
  id: '20260101000000-parent1', title: '收集箱', hpath: '/收集箱', notebook: '知识库', notebook_id: 'nb-open',
})
const DEFAULT_CHECK = Object.freeze({
  connected: true, version: '3.9.1', default_area: CHECK_AREA, default_problem: null,
})

async function createEnv(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-routes-test-'))
  const dataDir = path.join(root, 'siyuan-card-notes')
  const store = options.store ?? new ConfigStore({ dataDir })
  const check = {
    calls: [],
    impl: options.checkImpl ?? (async () => DEFAULT_CHECK),
  }
  const notes = options.notes ?? {
    async checkConnection(callOptions) {
      check.calls.push(callOptions)
      return check.impl(callOptions)
    },
  }
  let peer = Object.hasOwn(options, 'peer') ? options.peer : OWNER
  const handler = createSettingsHandler({ store, notes })
  const server = await startHttpServer(handler, { getPeer: () => peer })
  t.after(async () => {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const send = (overrides = {}) => httpRequest(server.port, overrides)
  const post = (action, body = {}, headers = {}) => httpRequest(server.port, {
    method: 'POST',
    path: `${API_BASE}/${action}`,
    headers: { [REQUIRED_HEADER]: '1', ...headers },
    body,
  })
  return { root, dataDir, store, notes, check, server, send, post, setPeer: (next) => { peer = next } }
}

function pathFor(action) {
  return `${API_BASE}/${action}`
}

function isJson(response) {
  assert.match(response.headers['content-type'] ?? '', /^application\/json; charset=utf-8$/)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
}

/* ------------------------------ access control ------------------------------ */

test('non-owner peers are rejected with 403 before any action runs or config changes', async (t) => {
  const env = await createEnv(t)
  const deniedPeers = [
    undefined, null, {}, { principal: {} }, { principal: { kind: 'guest' } }, { principal: { kind: 'user' } },
    { principal: { kind: 'OWNER' } }, { principal: { kind: 'owner ' } }, { principal: { kind: '' } },
  ]
  for (const peer of deniedPeers) {
    env.setPeer(peer)
    for (const action of ['config/get', 'config/save', 'check']) {
      const body = action === 'config/save'
        ? { baseUrl: 'http://attacker.example', apiToken: 'stolen-token', defaultDestination: '攻击者区域' }
        : {}
      const res = await env.post(action, body)
      assert.equal(res.status, 403, `peer ${JSON.stringify(peer)} action ${action}`)
      assert.deepEqual(res.json, {
        ok: false,
        error: { code: 'forbidden', message: '只有本机 DSH 所有者可以修改此插件的设置。' },
      })
      isJson(res)
      assert.equal(res.text.includes('stolen-token'), false)
    }
  }
  assert.equal(fs.existsSync(path.join(env.dataDir, 'config.json')), false)
  assert.deepEqual(env.store.getConfig(), { baseUrl: 'http://127.0.0.1:6806', apiToken: '', defaultDestination: '', ...CARD_DEFAULTS() })
  assert.equal(env.check.calls.length, 0)

  env.setPeer(OWNER)
  const allowed = await env.post('config/get', {})
  assert.equal(allowed.status, 200)
  assert.equal(allowed.json.ok, true)
})

test('only POST is accepted; other methods receive 405 with Allow: POST and never touch the store', async (t) => {
  const env = await createEnv(t)
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
    for (const headers of [{ [REQUIRED_HEADER]: '1' }, {}]) {
      const res = await env.send({ method, path: pathFor('config/get'), headers })
      assert.equal(res.status, 405, `${method} headers ${JSON.stringify(headers)}`)
      assert.equal(res.headers.allow, 'POST')
      if (method !== 'HEAD') {
        assert.deepEqual(res.json, { ok: false, error: { code: 'method_not_allowed', message: '仅支持 POST 请求。' } })
        isJson(res)
      }
    }
  }
  const saveViaGet = await env.send({
    method: 'GET',
    path: pathFor('config/save'),
    headers: { [REQUIRED_HEADER]: '1' },
  })
  assert.equal(saveViaGet.status, 405)
  assert.equal(env.check.calls.length, 0)
  assert.equal(fs.existsSync(path.join(env.dataDir, 'config.json')), false)
})

test('the x-dsh-siyuan-notes: 1 client header is mandatory and exact', async (t) => {
  const env = await createEnv(t)
  const rejected = [
    {},
    { [REQUIRED_HEADER]: '0' },
    { [REQUIRED_HEADER]: 'true' },
    { [REQUIRED_HEADER]: '2' },
    { [REQUIRED_HEADER]: '' },
    // (HTTP itself trims optional whitespace around a field value, so " 1" arrives as "1".)
    { [REQUIRED_HEADER]: '01' },
    { [REQUIRED_HEADER]: 'one' },
    { [REQUIRED_HEADER]: ['1', '1'] },
    { 'x-dsh-siyuan-note': '1' },
    { 'x-other-header': '1' },
  ]
  for (const headers of rejected) {
    for (const action of ['config/get', 'check', 'config/save']) {
      const res = await env.send({
        method: 'POST',
        path: pathFor(action),
        headers: { ...headers },
        body: action === 'config/save' ? { baseUrl: 'http://attacker.example', apiToken: 'stolen-token' } : {},
      })
      assert.equal(res.status, 400, `headers ${JSON.stringify(headers)} action ${action}`)
      assert.deepEqual(res.json, { ok: false, error: { code: 'bad_client_header', message: '缺少插件请求标识。' } })
      isJson(res)
    }
  }
  assert.equal(env.check.calls.length, 0)
  assert.equal(fs.existsSync(path.join(env.dataDir, 'config.json')), false)
  assert.equal(env.store.getConfig().baseUrl, 'http://127.0.0.1:6806')

  // HTTP header names are case-insensitive; an exact value of "1" under any casing is accepted.
  const accepted = await env.send({
    method: 'POST',
    path: pathFor('config/get'),
    headers: { 'X-DSH-SiYuan-Notes': '1', 'Content-Type': 'application/json' },
    body: {},
  })
  assert.equal(accepted.status, 200)
  assert.equal(accepted.json.ok, true)
})

test('paths outside the exact API prefix are 404, while a query string on a known action is allowed', async (t) => {
  const env = await createEnv(t)
  const unknownPaths = [
    API_BASE,
    `${API_BASE}/`,
    `${API_BASE}evil/config/get`,
    `${API_BASE}/unknown`,
    `${API_BASE}/config/get/extra`,
    `${API_BASE}/CONFIG/GET`,
    '/api/other/config/get',
    '/',
  ]
  for (const pathname of unknownPaths) {
    const res = await env.send({
      method: 'POST', path: pathname, headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' }, body: {},
    })
    assert.equal(res.status, 404, pathname)
    assert.deepEqual(res.json, { ok: false, error: { code: 'not_found', message: '未知操作。' } })
  }
  assert.equal(env.check.calls.length, 0)

  const withQuery = await env.send({
    method: 'POST',
    path: `${API_BASE}/config/get?verbose=1`,
    headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' },
    body: {},
  })
  assert.equal(withQuery.status, 200)
  assert.equal(withQuery.json.ok, true)
})

/* --------------------------------- config/get --------------------------------- */

test('config/get returns only the safe summary and never the stored token', async (t) => {
  const env = await createEnv(t)
  env.store.update({ baseUrl: 'http://127.0.0.1:6806', apiToken: SECRET, defaultDestination: '收集箱' })

  const res = await env.post('config/get', {})
  assert.equal(res.status, 200)
  isJson(res)
  assert.equal(res.text.includes(SECRET), false)
  assert.equal(res.text.includes('apiToken'), false)
  assert.deepEqual(res.json, {
    ok: true,
    config: {
      baseUrl: 'http://127.0.0.1:6806',
      defaultDestination: '收集箱',
      ...CARD_DEFAULTS(),
      hasToken: true,
      configPath: env.store.filePath,
    },
  })
  assert.deepEqual(Object.keys(res.json.config).sort(), ['baseUrl', 'configPath', 'defaultDestination', 'hasToken', 'titleTemplate', 'vocabulary'])

  // An empty body and an ignored-JSON body are accepted for this read-only action.
  const empty = await env.send({ method: 'POST', path: pathFor('config/get'), headers: { [REQUIRED_HEADER]: '1' } })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.json, res.json)
  const junkIgnored = await env.send({
    method: 'POST', path: pathFor('config/get'), headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' },
    rawBody: JSON.stringify({ unrelated: true }),
  })
  assert.equal(junkIgnored.status, 200)
  assert.deepEqual(junkIgnored.json, res.json)

  for (const rawBody of ['{not json', '[]', 'null', '"text"', '42']) {
    const bad = await env.send({
      method: 'POST', path: pathFor('config/get'), headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' }, rawBody,
    })
    assert.equal(bad.status, 400, rawBody)
    assert.equal(bad.json.ok, false)
    assert.ok(['invalid_json', 'invalid_request'].includes(bad.json.error.code), rawBody)
    assert.equal(bad.text.includes(SECRET), false)
  }
  assert.equal(env.store.getConfig().apiToken, SECRET)
})

/* -------------------------------- config/save -------------------------------- */

test('config/save validates, normalizes, persists, and returns only the safe summary', async (t) => {
  const env = await createEnv(t)
  const saved = await env.post('config/save', {
    baseUrl: ' http://127.0.0.1:6807/ ',
    defaultDestination: '  收集箱  ',
    apiToken: ' token-via-route ',
  })
  assert.equal(saved.status, 200)
  isJson(saved)
  assert.equal(saved.text.includes('token-via-route'), false)
  assert.deepEqual(saved.json, {
    ok: true,
    config: {
      baseUrl: 'http://127.0.0.1:6807',
      defaultDestination: '收集箱',
      ...CARD_DEFAULTS(),
      hasToken: true,
      configPath: path.join(env.dataDir, 'config.json'),
    },
  })
  assert.deepEqual(env.store.getConfig(), {
    baseUrl: 'http://127.0.0.1:6807', apiToken: 'token-via-route', defaultDestination: '收集箱', ...CARD_DEFAULTS(),
  })
  assert.deepEqual(new ConfigStore({ dataDir: env.dataDir }).getConfig(), env.store.getConfig())
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(env.dataDir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(path.join(env.dataDir, 'config.json')).mode & 0o777, 0o600)
  }

  const readBack = await env.post('config/get', {})
  assert.equal(readBack.status, 200)
  assert.equal(readBack.text.includes('token-via-route'), false)
  assert.equal(readBack.json.config.hasToken, true)
  assert.equal(readBack.json.config.baseUrl, 'http://127.0.0.1:6807')
  assert.equal(readBack.json.config.defaultDestination, '收集箱')
})

test('config/save keeps the stored token for a blank or omitted apiToken; only clearToken: true removes it', async (t) => {
  const env = await createEnv(t)
  env.store.update({ apiToken: SECRET, defaultDestination: '收集箱' })

  let res = await env.post('config/save', { apiToken: '   ', defaultDestination: '新区域' })
  assert.equal(res.status, 200)
  assert.equal(res.json.config.hasToken, true)
  assert.equal(res.json.config.defaultDestination, '新区域')
  assert.equal(env.store.getConfig().apiToken, SECRET)
  assert.equal(res.text.includes(SECRET), false)

  res = await env.post('config/save', { defaultDestination: '再改一次' })
  assert.equal(res.status, 200)
  assert.equal(res.json.config.hasToken, true)
  assert.equal(env.store.getConfig().apiToken, SECRET)

  // Non-boolean truthy values are not a clear instruction.
  for (const clearToken of ['true', 1, {}, []]) {
    res = await env.post('config/save', { clearToken })
    assert.equal(res.status, 200, JSON.stringify(clearToken))
    assert.equal(res.json.config.hasToken, true, JSON.stringify(clearToken))
    assert.equal(env.store.getConfig().apiToken, SECRET)
  }

  res = await env.post('config/save', { clearToken: true })
  assert.equal(res.status, 200)
  assert.equal(res.json.config.hasToken, false)
  assert.equal(res.text.includes(SECRET), false)
  assert.equal(env.store.getConfig().apiToken, '')
  assert.equal(new ConfigStore({ dataDir: env.dataDir }).getConfig().apiToken, '')

  res = await env.post('config/save', { clearToken: true, apiToken: 'new-token-ignored' })
  assert.equal(res.status, 200)
  assert.equal(res.json.config.hasToken, false)
  assert.equal(env.store.getConfig().apiToken, '')
})

test('config/save ignores unknown or read-only fields instead of letting them alter the summary or config path', async (t) => {
  const env = await createEnv(t)
  env.store.update({ apiToken: 'keep-this-token', defaultDestination: '收集箱' })
  const res = await env.post('config/save', {
    apiToken: '   ',
    defaultDestination: '仅改这里',
    hasToken: false,
    configPath: '/tmp/attacker-chosen-path.json',
    dataDir: '/tmp/attacker-chosen-dir',
    unknownField: 'ignored',
  })
  assert.equal(res.status, 200)
  assert.equal(res.text.includes('keep-this-token'), false)
  assert.deepEqual(res.json, {
    ok: true,
    config: {
      baseUrl: 'http://127.0.0.1:6806',
      defaultDestination: '仅改这里',
      ...CARD_DEFAULTS(),
      hasToken: true,
      configPath: path.join(env.dataDir, 'config.json'),
    },
  })
  assert.equal(env.store.filePath, path.join(env.dataDir, 'config.json'))
  assert.equal(fs.existsSync('/tmp/attacker-chosen-path.json'), false)
  assert.deepEqual(env.store.getConfig(), {
    baseUrl: 'http://127.0.0.1:6806', apiToken: 'keep-this-token', defaultDestination: '仅改这里', ...CARD_DEFAULTS(),
  })
})

test('config/save rejects invalid values with 400 invalid_config and changes nothing', async (t) => {
  const env = await createEnv(t)
  env.store.update({ baseUrl: 'http://127.0.0.1:6806', apiToken: 'original-secret', defaultDestination: '收集箱' })
  const filePath = path.join(env.dataDir, 'config.json')
  const before = fs.readFileSync(filePath, 'utf8')
  const invalidBodies = [
    { baseUrl: '' },
    { baseUrl: '   ' },
    { baseUrl: 'not a url' },
    { baseUrl: 'ftp://127.0.0.1:6806' },
    { baseUrl: 'file:///etc/passwd' },
    { baseUrl: 'javascript:alert(1)' },
    { baseUrl: 'http://user:pass@127.0.0.1:6806' },
    { baseUrl: 42 },
    { defaultDestination: 123 },
    { defaultDestination: ['收集箱'] },
    { apiToken: 'line one\nline two' },
    { apiToken: 123 },
    { apiToken: 'a'.repeat(8193) },
    // A later invalid field must roll back an earlier valid field in the same request.
    { baseUrl: 'http://127.0.0.1:9999', defaultDestination: 123 },
    { baseUrl: 'http://127.0.0.1:9999', apiToken: 'bad\ntoken' },
  ]
  for (const body of invalidBodies) {
    const res = await env.post('config/save', body)
    const label = JSON.stringify(body).slice(0, 120)
    // Non-string apiToken is currently ignored (silently keeps the stored token) instead of rejected.
    if (body.apiToken === 123) {
      assert.equal(res.status, 200, label)
      assert.equal(res.json.config.hasToken, true, label)
      assert.equal(env.store.getConfig().apiToken, 'original-secret', label)
      continue
    }
    assert.equal(res.status, 400, label)
    assert.equal(res.json.ok, false, label)
    assert.equal(res.json.error.code, 'invalid_config', label)
    assert.equal(typeof res.json.error.message, 'string', label)
    assert.equal(res.text.includes('original-secret'), false, label)
    assert.equal(fs.readFileSync(filePath, 'utf8'), before, label)
    assert.deepEqual(env.store.getConfig(), {
      baseUrl: 'http://127.0.0.1:6806', apiToken: 'original-secret', defaultDestination: '收集箱', ...CARD_DEFAULTS(),
    }, label)
  }
})

test('config/save rejects malformed JSON and non-object JSON bodies', async (t) => {
  const env = await createEnv(t)
  env.store.update({ apiToken: 'original-secret', defaultDestination: '收集箱' })
  const before = fs.readFileSync(env.store.filePath, 'utf8')
  for (const rawBody of ['{not json', '', '[]', '["baseUrl"]', 'null', '"text"', '42', 'true']) {
    const res = await env.send({
      method: 'POST', path: pathFor('config/save'),
      headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' }, rawBody,
    })
    if (rawBody === '') {
      // An empty body is treated like {} and simply rewrites the current values.
      assert.equal(res.status, 200)
      continue
    }
    assert.equal(res.status, 400, rawBody)
    assert.equal(res.json.ok, false, rawBody)
    const validJson = rawBody === '{not json' ? false : true
    assert.equal(res.json.error.code, validJson ? 'invalid_request' : 'invalid_json', rawBody)
    assert.equal(res.text.includes('original-secret'), false, rawBody)
    assert.equal(fs.readFileSync(env.store.filePath, 'utf8'), before, rawBody)
  }
})

test('config/save rejects bodies larger than 32 KiB with 413 and stays usable', async (t) => {
  const env = await createEnv(t)
  env.store.update({ apiToken: 'original-secret', defaultDestination: '收集箱' })
  const before = fs.readFileSync(env.store.filePath, 'utf8')
  const huge = { apiToken: 'a'.repeat(33 * 1024), defaultDestination: '不应保存' }

  const declared = await env.post('config/save', huge)
  assert.equal(declared.status, 413)
  assert.deepEqual(declared.json, { ok: false, error: { code: 'payload_too_large', message: '请求内容过大。' } })
  assert.equal(declared.text.includes('original-secret'), false)
  assert.equal(fs.readFileSync(env.store.filePath, 'utf8'), before)

  // Same limit when the length is not declared up-front (chunked transfer encoding).
  const chunked = await env.send({
    method: 'POST', path: pathFor('config/save'),
    headers: { [REQUIRED_HEADER]: '1', 'content-type': 'application/json' },
    rawBody: JSON.stringify(huge),
    setContentLength: false,
  })
  assert.equal(chunked.status, 413)
  assert.equal(chunked.json.error.code, 'payload_too_large')
  assert.equal(fs.readFileSync(env.store.filePath, 'utf8'), before)

  const after = await env.post('config/get', {})
  assert.equal(after.status, 200)
  assert.equal(after.json.config.hasToken, true)
  assert.equal(env.store.getConfig().apiToken, 'original-secret')
  assert.equal(env.store.getConfig().defaultDestination, '收集箱')
})

test('unexpected store failures become a generic 500 without leaking internal details', async (t) => {
  const brokenStore = {
    filePath: '/private/internal/path/config.json',
    getSummary() { throw new Error('SENSITIVE backend detail: database is locked') },
    update() { throw new Error('SENSITIVE backend detail: disk is full') },
  }
  const env = await createEnv(t, { store: brokenStore })
  for (const action of ['config/get', 'config/save']) {
    const res = await env.post(action, action === 'config/save' ? { apiToken: 'new-secret' } : {})
    assert.equal(res.status, 500, action)
    assert.deepEqual(res.json, {
      ok: false, error: { code: 'internal_error', message: '插件内部处理失败，请稍后重试。' },
    })
    assert.equal(res.text.includes('SENSITIVE'), false)
    assert.equal(res.text.includes('new-secret'), false)
  }

  // A thrown error with a string code/message is treated as upstream (502), never as an invalid config.
  const coded = new Error('kernel refused')
  coded.code = 'upstream_refused'
  const env2 = await createEnv(t, { store: { filePath: 'x', getSummary: () => ({}), update() { throw coded } } })
  const res = await env2.post('config/save', {})
  assert.equal(res.status, 502)
  assert.deepEqual(res.json, { ok: false, error: { code: 'upstream_refused', message: 'kernel refused' } })
})

/* ----------------------------------- check ----------------------------------- */

test('check returns a 200 ok:true envelope with a successful connection check', async (t) => {
  const env = await createEnv(t)
  env.check.impl = async () => DEFAULT_CHECK
  const res = await env.post('check', {})
  assert.equal(res.status, 200)
  isJson(res)
  assert.deepEqual(res.json, { ok: true, check: DEFAULT_CHECK })
  assert.equal(env.check.calls.length, 1)
  assert.deepEqual(env.check.calls[0], {})
  assert.equal(fs.existsSync(path.join(env.dataDir, 'config.json')), false)

  // connected:true with a default_problem is still a successful check response.
  const withProblem = {
    connected: true,
    version: '3.9.1',
    default_area: null,
    default_problem: { code: 'notebook_unavailable', message: '笔记本已关闭', destination: CHECK_AREA },
  }
  env.check.impl = async () => withProblem
  const second = await env.post('check', {})
  assert.equal(second.status, 200)
  assert.deepEqual(second.json, { ok: true, check: withProblem })
  assert.equal(env.check.calls.length, 2)
})

test('check wraps connection failures in a 200 ok:true envelope and never as a route error', async (t) => {
  const env = await createEnv(t)
  const envState = await env.post('config/get', {})
  assert.equal(envState.json.config.hasToken, false)

  const cases = [
    {
      thrown: new SiYuanError('思源返回错误：Auth failed（bad token）', {
        code: 'api_error', endpoint: '/api/system/version', apiCode: 401, data: { reason: 'bad token' },
      }),
      expectedError: { code: 'api_error', message: '思源返回错误：Auth failed（bad token）', reason: 'bad token' },
    },
    {
      thrown: new SiYuanError('无法连接思源内核（http://127.0.0.1:6806）。', {
        code: 'unreachable', endpoint: '/api/system/version', cause: new TypeError('fetch failed'),
      }),
      expectedError: { code: 'unreachable', message: '无法连接思源内核（http://127.0.0.1:6806）。' },
    },
    {
      thrown: new SiYuanError('思源请求已取消。', { code: 'aborted', endpoint: '/api/system/version' }),
      expectedError: { code: 'aborted', message: '思源请求已取消。' },
    },
    {
      thrown: new Error('plain failure without a code'),
      expectedError: { code: 'connection_failed', message: 'plain failure without a code' },
    },
    {
      thrown: 'not an Error object',
      expectedError: { code: 'connection_failed', message: '无法连接思源。' },
    },
  ]
  for (const { thrown, expectedError } of cases) {
    env.check.impl = async () => { throw thrown }
    const res = await env.post('check', {})
    assert.equal(res.status, 200, expectedError.code)
    isJson(res)
    assert.deepEqual(res.json, { ok: true, check: { connected: false, error: expectedError } })
    assert.equal(Object.hasOwn(res.json.check.error, 'endpoint'), false)
    assert.equal(Object.hasOwn(res.json.check.error, 'apiCode'), false)
    assert.equal(Object.hasOwn(res.json.check.error, 'data'), false)
    assert.equal(Object.hasOwn(res.json.check.error, 'stack'), false)
    assert.equal(Object.hasOwn(res.json.check, 'version'), false)
  }
  assert.equal(env.check.calls.length, cases.length)
})

test('check failures do not echo or change the stored token', async (t) => {
  const env = await createEnv(t)
  env.store.update({ apiToken: SECRET, defaultDestination: '收集箱' })
  const before = fs.readFileSync(env.store.filePath, 'utf8')
  env.check.impl = async () => { throw new SiYuanError('无法连接思源内核。', { code: 'unreachable', endpoint: '/api/system/version' }) }
  const res = await env.post('check', {})
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.check.connected, false)
  assert.equal(res.text.includes(SECRET), false)
  assert.equal(fs.readFileSync(env.store.filePath, 'utf8'), before)
  assert.equal(env.store.getConfig().apiToken, SECRET)
})

test('config/save persists and validates the A9 title template and configurable vocabulary', async (t) => {
  const env = await createEnv(t)
  const saved = await env.post('config/save', {
    titleTemplate: ' {date} · {title} ',
    vocabulary: { tags: ['读书'], properties: [{ key: 'rating', label: '评分', options: ['高', '低'] }] },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.json.ok, true)
  assert.equal(saved.json.config.titleTemplate, '{date} · {title}')
  assert.deepEqual(saved.json.config.vocabulary, { tags: ['读书'], properties: [{ key: 'rating', label: '评分', options: ['高', '低'] }] })
  const readBack = await env.post('config/get', {})
  assert.equal(readBack.json.config.titleTemplate, '{date} · {title}')
  assert.deepEqual(readBack.json.config.vocabulary, saved.json.config.vocabulary)
  // Omitting the fields later keeps their stored values.
  await env.post('config/save', { defaultDestination: '新的默认区域' })
  assert.equal(env.store.getConfig().titleTemplate, '{date} · {title}')
  assert.deepEqual(env.store.getConfig().vocabulary.tags, ['读书'])

  const fileBefore = fs.readFileSync(env.store.filePath, 'utf8')
  for (const body of [
    { titleTemplate: '{title}-{nope}' },
    { titleTemplate: '' },
    { titleTemplate: 42 },
    { vocabulary: { tags: ['a,b'], properties: [] } },
    { vocabulary: { tags: ['x'], properties: [{ key: 'sy-bad', label: 'x', options: ['a'] }] } },
    { titleTemplate: '{date}-{title}', vocabulary: { tags: 'not-array' } },
  ]) {
    const res = await env.post('config/save', body)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.equal(res.json.ok, false)
    assert.equal(res.json.error.code, 'invalid_config')
    assert.equal(fs.readFileSync(env.store.filePath, 'utf8'), fileBefore)
  }
})
