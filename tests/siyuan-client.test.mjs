import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SiYuanClient, SiYuanError } from '../lib/siyuan-client.js'

const BASE = 'http://127.0.0.1:6806'

function fakeFetch(responder) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    return responder(url, init, calls.length - 1)
  }
  return { calls, fetchImpl }
}

function envelopeResponse(envelope, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => envelope }
}

function makeClient(fetchImpl, config = { baseUrl: BASE, apiToken: '' }, extra = {}) {
  return new SiYuanClient({ fetchImpl, getConfig: () => config, ...extra })
}

test('sends POST JSON to baseUrl + endpoint and unwraps data when code is 0', async () => {
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, msg: '', data: { answer: 42, list: [] } }))
  const client = makeClient(fetchImpl, { baseUrl: `${BASE}/`, apiToken: '' })

  const result = await client.request('/api/test/echo', { hello: '世界', nested: { a: 1 } })

  assert.deepEqual(result, { answer: 42, list: [] })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${BASE}/api/test/echo`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
  assert.deepEqual(calls[0].body, { hello: '世界', nested: { a: 1 } })
  assert.equal(calls[0].init.body, JSON.stringify({ hello: '世界', nested: { a: 1 } }))
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test('omits Authorization when no token is configured or the token is not a non-empty string', async () => {
  for (const apiToken of ['', undefined, null, 42, {}]) {
    const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: 'ok' }))
    const client = makeClient(fetchImpl, { baseUrl: BASE, apiToken })
    assert.equal(await client.request('/api/test'), 'ok')
    assert.equal(Object.hasOwn(calls[0].init.headers, 'Authorization'), false, `token ${JSON.stringify(apiToken)} must not add a header`)
    assert.equal(Object.hasOwn(calls[0].init.headers, 'authorization'), false)
  }
})

test('sends Authorization: Token <token> exactly when a token is present', async () => {
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: 'ok' }))
  const client = makeClient(fetchImpl, { baseUrl: BASE, apiToken: 'my-api-token' })
  await client.request('/api/test')
  assert.equal(calls[0].init.headers.Authorization, 'Token my-api-token')
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
})

test('code != 0 throws SiYuanError(api_error) with apiCode, endpoint, data, and reason in the message', async () => {
  const data = { reason: 'bad token', extra: 1 }
  const { fetchImpl } = fakeFetch(() => envelopeResponse({ code: 401, msg: 'Auth failed', data }))
  const client = makeClient(fetchImpl, { baseUrl: BASE, apiToken: 'wrong' })

  await assert.rejects(client.request('/api/test/denied', { a: 1 }), (error) => {
    assert.ok(error instanceof SiYuanError)
    assert.equal(error.name, 'SiYuanError')
    assert.equal(error.code, 'api_error')
    assert.equal(error.apiCode, 401)
    assert.equal(error.endpoint, '/api/test/denied')
    assert.deepEqual(error.data, data)
    assert.match(error.message, /Auth failed/)
    assert.match(error.message, /bad token/)
    return true
  })
})

test('code != 0 without msg or data.reason still yields an api_error', async () => {
  const { fetchImpl } = fakeFetch(() => envelopeResponse({ code: -1, msg: '', data: null }))
  const client = makeClient(fetchImpl)
  await assert.rejects(client.request('/api/test'), (error) => {
    assert.ok(error instanceof SiYuanError)
    assert.equal(error.code, 'api_error')
    assert.equal(error.apiCode, -1)
    assert.equal(error.data, null)
    assert.match(error.message, /未知错误/)
    return true
  })
})

test('non-2xx HTTP responses throw http_error without trusting the body', async () => {
  for (const status of [401, 403, 500, 502]) {
    let jsonCalled = false
    const { fetchImpl } = fakeFetch(() => ({
      ok: false, status, json: async () => { jsonCalled = true; return { code: 0 } },
    }))
    const client = makeClient(fetchImpl)
    await assert.rejects(client.request('/api/test'), (error) => {
      assert.ok(error instanceof SiYuanError)
      assert.equal(error.code, 'http_error')
      assert.equal(error.endpoint, '/api/test')
      assert.ok(error.message.includes(String(status)))
      return true
    })
    assert.equal(jsonCalled, false)
  }
})

test('a network failure becomes unreachable with the original error as cause', async () => {
  const networkError = new TypeError('fetch failed')
  const { fetchImpl } = fakeFetch(() => { throw networkError })
  const client = makeClient(fetchImpl, { baseUrl: `${BASE}/`, apiToken: '' })
  await assert.rejects(client.request('/api/test'), (error) => {
    assert.ok(error instanceof SiYuanError)
    assert.equal(error.code, 'unreachable')
    assert.equal(error.endpoint, '/api/test')
    assert.equal(error.cause, networkError)
    assert.ok(error.message.includes(BASE))
    return true
  })
})

test('unparseable or structurally invalid envelopes throw invalid_response', async () => {
  for (const body of ['<html>not json</html>', 'null', '[]', '{}', '{"code":"0","data":1}', '{"data":1}']) {
    const { fetchImpl } = fakeFetch(() => {
      const response = new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
      return { ok: true, status: 200, json: () => response.json() }
    })
    const client = makeClient(fetchImpl)
    await assert.rejects(client.request('/api/test'), (error) => {
      assert.ok(error instanceof SiYuanError)
      assert.equal(error.code, 'invalid_response')
      assert.equal(error.endpoint, '/api/test')
      return true
    }, `body ${body} should be rejected`)
  }
})

test('a slow kernel times out as code=timeout', async () => {
  const { fetchImpl } = fakeFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')), { once: true })
  }))
  const client = makeClient(fetchImpl, { baseUrl: BASE, apiToken: '' }, { timeoutMs: 25 })
  const started = Date.now()
  await assert.rejects(client.request('/api/slow'), (error) => {
    assert.ok(error instanceof SiYuanError)
    assert.equal(error.code, 'timeout')
    assert.equal(error.endpoint, '/api/slow')
    return true
  })
  assert.ok(Date.now() - started < 2000)
})

test('an already-aborted or in-flight caller signal becomes code=aborted', async () => {
  const pre = new AbortController()
  pre.abort()
  {
    let called = false
    const client = makeClient(async () => { called = true; return envelopeResponse({ code: 0 }) })
    await assert.rejects(client.request('/api/test', {}, pre.signal), (error) => {
      assert.ok(error instanceof SiYuanError)
      assert.equal(error.code, 'aborted')
      return true
    })
    assert.equal(called, false)
  }
  {
    const controller = new AbortController()
    const { fetchImpl } = fakeFetch((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted in flight')), { once: true })
    }))
    const client = makeClient(fetchImpl, { baseUrl: BASE, apiToken: '' }, { timeoutMs: 5000 })
    const pending = client.request('/api/slow', {}, controller.signal)
    setTimeout(() => controller.abort(), 10)
    await assert.rejects(pending, (error) => {
      assert.ok(error instanceof SiYuanError)
      assert.equal(error.code, 'aborted')
      return true
    })
  }
})

test('version() calls /api/system/version and stringifies the data', async () => {
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: '3.9.1' }))
  const client = makeClient(fetchImpl)
  assert.equal(await client.version(), '3.9.1')
  assert.equal(calls[0].url, `${BASE}/api/system/version`)
  assert.deepEqual(calls[0].body, {})

  const numeric = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data: 42 })).fetchImpl)
  assert.equal(await numeric.version(), '42')
  const empty = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data: null })).fetchImpl)
  assert.equal(await empty.version(), '')
})

test('lsNotebooks() normalizes notebooks, accepts {notebooks} or an array, and drops unusable rows', async () => {
  const payload = {
    notebooks: [
      { id: 'nb1', name: '知识库', closed: false, icon: '1f4d5', extra: 'ignored' },
      { id: 'nb2', closed: true },
      { id: 42, name: 'bad id' },
      { name: 'missing id' },
      null,
      { id: 'nb3', name: null },
      { id: 'nb4', name: '字符', closed: 'true' },
    ],
  }
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: payload }))
  const client = makeClient(fetchImpl)
  assert.deepEqual(await client.lsNotebooks(), [
    { id: 'nb1', name: '知识库', closed: false },
    { id: 'nb2', name: '', closed: true },
    { id: 'nb3', name: '', closed: false },
    { id: 'nb4', name: '字符', closed: false },
  ])
  assert.equal(calls[0].url, `${BASE}/api/notebook/lsNotebooks`)
  assert.deepEqual(calls[0].body, {})

  const fromArray = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data: [{ id: 'a', name: 'A' }] })).fetchImpl)
  assert.deepEqual(await fromArray.lsNotebooks(), [{ id: 'a', name: 'A', closed: false }])
  const fromJunk = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data: null })).fetchImpl)
  assert.deepEqual(await fromJunk.lsNotebooks(), [])
})

test('querySql() sends {stmt} to /api/query/sql and returns an array or []', async () => {
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: [{ id: 'row1' }] }))
  const client = makeClient(fetchImpl)
  assert.deepEqual(await client.querySql('SELECT 1'), [{ id: 'row1' }])
  assert.equal(calls[0].url, `${BASE}/api/query/sql`)
  assert.deepEqual(calls[0].body, { stmt: 'SELECT 1' })

  const nonArray = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data: { not: 'an array' } })).fetchImpl)
  assert.deepEqual(await nonArray.querySql('SELECT 1'), [])
})

test('createDocByParent() forwards its payload unchanged and returns the unwrapped data', async () => {
  const requestBody = {
    notebook: 'nb1', parentID: 'p1', id: 'new-id',
    title: { format: 'plain', text: '新卡片' }, markdown: '# 正文', nameConditions: [],
  }
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: { id: 'new-id' } }))
  const client = makeClient(fetchImpl)
  assert.deepEqual(await client.createDocByParent(requestBody), { id: 'new-id' })
  assert.equal(calls[0].url, `${BASE}/api/filetree/createDocByParent`)
  assert.deepEqual(calls[0].body, requestBody)
})

test('listDocsByPath() sends {notebook, path} and returns files or []', async () => {
  const files = [{ id: 'c1', name: '卡片一' }]
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: { files } }))
  const client = makeClient(fetchImpl)
  assert.deepEqual(await client.listDocsByPath('nb1', '/p1.sy'), files)
  assert.equal(calls[0].url, `${BASE}/api/filetree/listDocsByPath`)
  assert.deepEqual(calls[0].body, { notebook: 'nb1', path: '/p1.sy' })

  for (const data of [null, {}, { files: 'nope' }]) {
    const odd = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data })).fetchImpl)
    assert.deepEqual(await odd.listDocsByPath('nb1', '/p1.sy'), [])
  }
})

test('constructor requires a getConfig function', () => {
  assert.throws(() => new SiYuanClient({}), TypeError)
  assert.throws(() => new SiYuanClient({ getConfig: 'nope' }), TypeError)
  assert.ok(new SiYuanClient({ getConfig: () => ({ baseUrl: BASE }) }) instanceof SiYuanClient)
})

test('block attribute methods use the SiYuan 3.9.1 attribute endpoints and normalize read results', async () => {
  {
    const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: { tags: '摘录,想法', 'custom-type': '想法' } }))
    const client = makeClient(fetchImpl)
    assert.deepEqual(await client.getBlockAttrs('b1'), { tags: '摘录,想法', 'custom-type': '想法' })
    assert.equal(calls[0].url, `${BASE}/api/attr/getBlockAttrs`)
    assert.deepEqual(calls[0].body, { id: 'b1' })
  }
  for (const data of [null, [], 'text', 42]) {
    const client = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data })).fetchImpl)
    assert.deepEqual(await client.getBlockAttrs('b1'), {})
  }
  {
    const attrs = { tags: '摘录', 'custom-type': '想法' }
    const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: null }))
    const client = makeClient(fetchImpl)
    assert.equal(await client.setBlockAttrs('d1', attrs), null)
    assert.equal(calls[0].url, `${BASE}/api/attr/setBlockAttrs`)
    assert.deepEqual(calls[0].body, { id: 'd1', attrs })
  }
})

test('card lookup methods read block info and hpath and expose safe fallbacks', async () => {
  {
    const info = { rootID: 'd1', rootTitle: '卡片', box: 'nb1', path: '/d1.sy', rootChildID: 'd1' }
    const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: info }))
    const client = makeClient(fetchImpl)
    assert.deepEqual(await client.getBlockInfo('d1'), info)
    assert.equal(calls[0].url, `${BASE}/api/block/getBlockInfo`)
    assert.deepEqual(calls[0].body, { id: 'd1' })
  }
  for (const data of [null, [], 'x']) {
    const client = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data })).fetchImpl)
    assert.equal(await client.getBlockInfo('d1'), null)
  }
  {
    const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: '/收集箱/卡片' }))
    const client = makeClient(fetchImpl)
    assert.equal(await client.getHPathById('d1'), '/收集箱/卡片')
    assert.equal(calls[0].url, `${BASE}/api/filetree/getHPathByID`)
    assert.deepEqual(calls[0].body, { id: 'd1' })
  }
  for (const data of [null, {}, 42]) {
    const client = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data })).fetchImpl)
    assert.equal(await client.getHPathById('d1'), '')
  }
})

test('getChildBlocks returns normalized direct blocks and drops unusable rows', async () => {
  const payload = [
    { id: 'b1', type: 'NodeParagraph', subType: '', markdown: '正文', Content: 'ignored' },
    { id: 'b2', type: 'NodeHeading', sub_type: 'h2', content: '标题', markdown: null },
    { id: 42, markdown: 'bad' }, null, { type: 'NodeParagraph' },
  ]
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: payload }))
  const client = makeClient(fetchImpl)
  assert.deepEqual(await client.getChildBlocks('d1'), [
    { id: 'b1', type: 'NodeParagraph', subType: '', markdown: '正文' },
    { id: 'b2', type: 'NodeHeading', subType: 'h2', markdown: '标题' },
  ])
  assert.equal(calls[0].url, `${BASE}/api/block/getChildBlocks`)
  assert.deepEqual(calls[0].body, { id: 'd1' })
  for (const data of [null, {}, 'x']) {
    const odd = makeClient(fakeFetch(() => envelopeResponse({ code: 0, data })).fetchImpl)
    assert.deepEqual(await odd.getChildBlocks('d1'), [])
  }
})

test('appendBlock, updateBlock, deleteBlock and removeDocByID forward exact 3.9.1 payloads', async () => {
  const { calls, fetchImpl } = fakeFetch(() => envelopeResponse({ code: 0, data: [] }))
  const client = makeClient(fetchImpl)
  const append = { parentID: 'd1', dataType: 'markdown', data: '补充' }
  const update = { id: 'b1', dataType: 'markdown', data: '新内容' }
  await client.appendBlock(append)
  assert.equal(calls[0].url, `${BASE}/api/block/appendBlock`)
  assert.deepEqual(calls[0].body, append)
  await client.updateBlock(update)
  assert.equal(calls[1].url, `${BASE}/api/block/updateBlock`)
  assert.deepEqual(calls[1].body, update)
  await client.deleteBlock('b1')
  assert.equal(calls[2].url, `${BASE}/api/block/deleteBlock`)
  assert.deepEqual(calls[2].body, { id: 'b1' })
  await client.removeDocById('d1')
  assert.equal(calls[3].url, `${BASE}/api/filetree/removeDocByID`)
  assert.deepEqual(calls[3].body, { id: 'd1' })
})
