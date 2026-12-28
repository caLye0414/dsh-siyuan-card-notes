import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SiYuanNotes, createSiYuanNotesTools } from '../lib/siyuan-notes.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import {
  CLOSED_NOTEBOOK,
  FakeSiYuanClient,
  IDS,
  NOTEBOOK,
  OTHER_NOTEBOOK,
  childKey,
  makeChild,
  makeNotebook,
  makeRow,
} from './helpers/fake-siyuan.mjs'

const BASE = 'http://127.0.0.1:6806'
const PARENT_PATH = `/${IDS.parent}.sy`

function parentRow(overrides = {}) {
  return makeRow({
    id: IDS.parent, box: NOTEBOOK.id, path: PARENT_PATH, hpath: '/收集箱', content: '收集箱', updated: 100,
    ...overrides,
  })
}

function setup(options = {}) {
  const {
    config = { defaultDestination: IDS.parent },
    notebooks = [NOTEBOOK, OTHER_NOTEBOOK],
    rows = [parentRow()],
    children = {},
    generateIds = [IDS.card, IDS.card2, IDS.card3],
    ...fakeOptions
  } = options
  const fake = new FakeSiYuanClient({ notebooks, rows, children, ...fakeOptions })
  const ids = [...generateIds]
  const notes = new SiYuanNotes({
    client: fake,
    getConfig: () => ({ baseUrl: BASE, apiToken: '', defaultDestination: '', ...config }),
    generateId: () => ids.shift() ?? 'exhausted-id',
  })
  const tools = createSiYuanNotesTools(notes)
  return { fake, notes, tools, byName: Object.fromEntries(tools.map((tool) => [tool.name, tool])) }
}

const expectedParent = { id: IDS.parent, title: '收集箱', hpath: '/收集箱', notebook: '知识库', notebook_id: NOTEBOOK.id }

test('createSiYuanNotesTools exposes all seven model tools with closed object schemas and JSON render', () => {
  const tools = createSiYuanNotesTools({})
  assert.deepEqual(tools.map((tool) => tool.name), [
    'siyuan_notes_list_areas', 'siyuan_notes_save_card', 'siyuan_notes_check',
    'siyuan_notes_save_excerpt', 'siyuan_notes_plan_update', 'siyuan_notes_apply_update', 'siyuan_notes_undo_last',
  ])
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))

  const list = byName.siyuan_notes_list_areas
  assert.equal(list.parameters.type, 'object')
  assert.equal(list.parameters.additionalProperties, false)
  assert.deepEqual(Object.keys(list.parameters.properties).sort(), ['limit', 'query'])
  assert.equal(list.parameters.properties.query.type, 'string')
  assert.equal(list.parameters.properties.limit.type, 'integer')

  const save = byName.siyuan_notes_save_card
  assert.equal(save.parameters.additionalProperties, false)
  assert.deepEqual(save.parameters.required, ['title', 'markdown'])
  assert.deepEqual(Object.keys(save.parameters.properties).sort(), ['destination', 'markdown', 'properties', 'source', 'tags', 'title'])
  for (const field of ['title', 'markdown', 'destination']) {
    assert.equal(save.parameters.properties[field].type, 'string')
  }
  assert.equal(save.parameters.properties.tags.type, 'array')
  assert.equal(save.parameters.properties.properties.type, 'object')
  assert.equal(save.parameters.properties.source.type, 'object')
  assert.equal(save.description.includes('同名'), true)
  assert.equal(save.description.includes('只新建子文档') || save.description.includes('新建一篇子文档'), true)

  const excerpt = byName.siyuan_notes_save_excerpt
  assert.equal(excerpt.parameters.additionalProperties, false)
  assert.deepEqual(excerpt.parameters.required, ['title', 'excerpt'])
  assert.deepEqual(Object.keys(excerpt.parameters.properties).sort(), ['annotation', 'destination', 'excerpt', 'properties', 'source', 'tags', 'title'])

  const plan = byName.siyuan_notes_plan_update
  assert.deepEqual(plan.parameters.required, ['card', 'action'])
  assert.deepEqual(plan.parameters.properties.action.enum, ['append', 'replace'])

  const apply = byName.siyuan_notes_apply_update
  assert.deepEqual(apply.parameters.required, ['plan_id', 'confirmed'])
  assert.equal(apply.parameters.properties.confirmed.type, 'boolean')

  const undo = byName.siyuan_notes_undo_last
  assert.deepEqual(undo.parameters.properties, {})
  assert.equal(undo.parameters.additionalProperties, false)

  const check = byName.siyuan_notes_check
  assert.equal(check.parameters.type, 'object')
  assert.deepEqual(check.parameters.properties, {})
  assert.equal(check.parameters.additionalProperties, false)

  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(tool.output.schema.type, 'object')
    const value = { ok: true, 文本: '卡片' }
    assert.deepEqual(tool.output.render({}, value), [{ type: 'text', text: JSON.stringify(value, null, 2) }])
  }
})

test('siyuan_notes_save_card executes createCard, forwards the abort signal, and returns its result', async () => {
  const { fake, byName } = setup()
  const controller = new AbortController()
  const result = await byName.siyuan_notes_save_card.execute(
    { title: '工具卡片', markdown: '## 正文' },
    { signal: controller.signal },
  )
  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.equal(result.destination_source, 'default')
  assert.equal(result.card.id, IDS.card)
  assert.equal(result.card.uri, `siyuan://blocks/${IDS.card}`)
  assert.deepEqual(result.parent, expectedParent)
  assert.equal(fake.calls.lsNotebooks[0], controller.signal)
  assert.equal(fake.calls.createDocByParent.length, 1)
})

test('siyuan_notes_save_card converts validation and duplicate failures into ok:false envelopes', async () => {
  {
    // No default destination here, so a non-string destination leaves the call without one.
    const { byName } = setup({ config: { defaultDestination: '' } })
    for (const [args, code] of [
      [undefined, 'invalid_title'],
      [{ title: '', markdown: '正文' }, 'invalid_title'],
      [{ title: '卡片', markdown: '' }, 'empty_markdown'],
      [{ title: '卡片', markdown: '正文', destination: 42 }, 'no_destination'],
    ]) {
      const result = await byName.siyuan_notes_save_card.execute(args)
      assert.equal(result.ok, false, `args ${JSON.stringify(args)}`)
      assert.equal(result.error.code, code)
      assert.equal(typeof result.error.message, 'string')
      assert.equal(Object.hasOwn(result.error, 'message'), true)
    }
  }
  {
    const { fake, byName } = setup({
      children: { [childKey(NOTEBOOK.id, PARENT_PATH)]: [makeChild({ id: IDS.existing, name: '已有卡片', path: `/${IDS.existing}.sy` })] },
    })
    const result = await byName.siyuan_notes_save_card.execute({ title: '已有卡片', markdown: '正文' })
    assert.equal(result.ok, false)
    // Message wording may evolve; the code, public payload, and absence of extra fields are the contract.
    assert.deepEqual(Object.keys(result.error).sort(), ['code', 'existing', 'message'])
    assert.equal(result.error.code, 'duplicate_title')
    assert.equal(typeof result.error.message, 'string')
    assert.match(result.error.message, /已有卡片/)
    assert.match(result.error.message, /重复创建/)
    assert.deepEqual(result.error.existing, {
      id: IDS.existing, title: '已有卡片', hpath: '/收集箱/已有卡片', notebook: '知识库', notebook_id: NOTEBOOK.id,
    })
    assert.equal(fake.calls.createDocByParent.length, 0)
  }
})

test('siyuan_notes_save_card exposes only public candidate fields for an ambiguous destination', async () => {
  const first = parentRow({ id: IDS.ambigA, box: NOTEBOOK.id, content: '同名文档', hpath: '/同名文档', path: `/${IDS.ambigA}.sy`, updated: 20 })
  const second = parentRow({ id: IDS.ambigB, box: OTHER_NOTEBOOK.id, content: '同名文档', hpath: '/同名文档', path: `/${IDS.ambigB}.sy`, updated: 10 })
  const { fake, byName } = setup({ config: { defaultDestination: '' }, rows: [first, second] })
  const result = await byName.siyuan_notes_save_card.execute({ title: '卡片', markdown: '正文', destination: '同名文档' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'destination_ambiguous')
  assert.equal(typeof result.error.message, 'string')
  assert.equal(Object.hasOwn(result.error, 'details'), false)
  assert.deepEqual(result.error.candidates, [
    { id: IDS.ambigA, title: '同名文档', hpath: '/同名文档', notebook: '知识库', notebook_id: NOTEBOOK.id },
    { id: IDS.ambigB, title: '同名文档', hpath: '/同名文档', notebook: '其他', notebook_id: OTHER_NOTEBOOK.id },
  ])
  assert.equal(result.error.candidates.some((item) => Object.hasOwn(item, 'path') || Object.hasOwn(item, 'notebook_closed')), false)
  assert.equal(fake.calls.createDocByParent.length, 0)
})

test('siyuan_notes_save_card passes SiYuanError codes and reasons through, and hides NotesError details', async () => {
  {
    const thrown = new SiYuanError('思源返回错误：kernel exploded', {
      code: 'api_error', endpoint: '/api/filetree/createDocByParent', apiCode: -1, data: { reason: 'writeFailed' },
    })
    const { byName } = setup({ createResponses: [{ throws: thrown }] })
    const result = await byName.siyuan_notes_save_card.execute({ title: '写失败', markdown: '正文' })
    assert.deepEqual(result, {
      ok: false,
      error: { code: 'api_error', message: '思源返回错误：kernel exploded', reason: 'writeFailed' },
    })
  }
  {
    const { byName } = setup({ fail: { lsNotebooks: new SiYuanError('无法连接思源内核。', { code: 'unreachable', endpoint: '/api/notebook/lsNotebooks' }) } })
    const result = await byName.siyuan_notes_save_card.execute({ title: '离线', markdown: '正文' })
    assert.deepEqual(result, { ok: false, error: { code: 'unreachable', message: '无法连接思源内核。' } })
  }
  {
    const { byName } = setup({ createResponses: [{ throws: new SiYuanError('kernel refused', { code: 'api_error', data: { reason: 'invalidTitle' } }) }] })
    const result = await byName.siyuan_notes_save_card.execute({ title: '坏标题', markdown: '正文' })
    assert.deepEqual(result, {
      ok: false,
      error: { code: 'invalid_title', message: '思源拒绝了这个标题：kernel refused', reason: 'invalidTitle' },
    })
  }
})

test('siyuan_notes_list_areas executes listAreas and returns ok:true with default_problem on resolution failure', async () => {
  {
    const { byName } = setup({ config: { defaultDestination: '' }, rows: [parentRow({ content: '收件箱', hpath: '/收件箱' })] })
    const result = await byName.siyuan_notes_list_areas.execute({ query: '收件箱' })
    assert.equal(result.ok, true)
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'no_destination')
    assert.deepEqual(result.areas, [{ ...expectedParent, title: '收件箱', hpath: '/收件箱' }])
  }
  {
    const { byName } = setup({ config: { defaultDestination: IDS.parent }, rows: [parentRow()] })
    const result = await byName.siyuan_notes_list_areas.execute({})
    assert.equal(result.ok, true)
    assert.deepEqual(result.default_area, expectedParent)
    assert.equal(Object.hasOwn(result, 'default_problem'), false)
    assert.deepEqual(result.areas, [expectedParent])
  }
  {
    const { byName } = setup()
    const result = await byName.siyuan_notes_list_areas.execute({ query: 'x'.repeat(201) })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'query_too_long')
    assert.equal(typeof result.error.message, 'string')
  }
  {
    const { byName } = setup({
      fail: { lsNotebooks: new SiYuanError('无法连接思源内核。', { code: 'unreachable', endpoint: '/api/notebook/lsNotebooks' }) },
    })
    const result = await byName.siyuan_notes_list_areas.execute({})
    assert.deepEqual(result, { ok: false, error: { code: 'unreachable', message: '无法连接思源内核。' } })
  }
})

test('siyuan_notes_check returns ok:true with connected/version/default area or default problem', async () => {
  {
    const { byName } = setup({ version: '3.9.1' })
    const result = await byName.siyuan_notes_check.execute({}, {})
    assert.deepEqual(result, {
      ok: true, connected: true, version: '3.9.1', default_area: expectedParent, default_problem: null,
    })
  }
  {
    const { byName } = setup({ config: { defaultDestination: '' }, version: '3.9.1' })
    const result = await byName.siyuan_notes_check.execute({})
    assert.equal(result.ok, true)
    assert.equal(result.connected, true)
    assert.equal(result.version, '3.9.1')
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'no_destination')
  }
})

test('siyuan_notes_check turns transport failures into ok:false envelopes', async () => {
  const offline = new SiYuanError('无法连接思源内核。', { code: 'unreachable', endpoint: '/api/system/version' })
  {
    const { byName } = setup({ fail: { version: offline } })
    const result = await byName.siyuan_notes_check.execute({})
    assert.deepEqual(result, { ok: false, error: { code: 'unreachable', message: '无法连接思源内核。' } })
  }
  {
    const apiError = new SiYuanError('思源返回错误：Auth failed（bad token）', {
      code: 'api_error', endpoint: '/api/system/version', apiCode: 401, data: { reason: 'bad token' },
    })
    const { byName } = setup({ fail: { version: apiError } })
    const result = await byName.siyuan_notes_check.execute({})
    assert.deepEqual(result, {
      ok: false, error: { code: 'api_error', message: '思源返回错误：Auth failed（bad token）', reason: 'bad token' },
    })
  }
})
