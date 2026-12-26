import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NotesError, SiYuanNotes, generateNodeId } from '../lib/siyuan-notes.js'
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
const PARENT2_PATH = `/${IDS.parent2}.sy`
const DOC_ID_RE = /^\d{14}-[0-9a-zA-Z]{7}$/

function parentRow(overrides = {}) {
  return makeRow({
    id: IDS.parent, box: NOTEBOOK.id, path: PARENT_PATH, hpath: '/收集箱', content: '收集箱', updated: 100,
    ...overrides,
  })
}

function parent2Row(overrides = {}) {
  return makeRow({
    id: IDS.parent2, box: NOTEBOOK.id, path: PARENT2_PATH, hpath: '/项目', content: '项目', updated: 90,
    ...overrides,
  })
}

function setup(options = {}) {
  const {
    config = { defaultDestination: IDS.parent },
    generateIds = [IDS.card, IDS.card2, IDS.card3],
    notebooks = [NOTEBOOK],
    rows = [parentRow()],
    children = {},
    ...fakeOptions
  } = options
  const fake = new FakeSiYuanClient({ notebooks, rows, children, ...fakeOptions })
  const ids = [...generateIds]
  let generated = 0
  const notes = new SiYuanNotes({
    client: fake,
    getConfig: () => ({ baseUrl: BASE, apiToken: '', defaultDestination: '', ...config }),
    generateId: () => {
      generated += 1
      return ids.shift() ?? `exhausted-id-${generated}`
    },
  })
  return { fake, notes, generatedCount: () => generated }
}

async function captureNotesError(promise, expectedCode) {
  let caught
  try {
    await promise
  } catch (error) {
    caught = error
  }
  assert.ok(caught, `expected NotesError(${expectedCode}) but the call resolved`)
  assert.ok(caught instanceof NotesError, `expected NotesError(${expectedCode}), got ${caught?.stack ?? caught}`)
  assert.equal(caught.name, 'NotesError')
  assert.equal(caught.code, expectedCode)
  return caught
}

function publicArea(row, notebook = NOTEBOOK) {
  return {
    id: row.id,
    title: row.content,
    hpath: row.hpath,
    notebook: notebook.name,
    notebook_id: row.box,
  }
}

function siyuanFailure(reason, message = `思源返回错误：${reason}`) {
  return new SiYuanError(message, {
    code: 'api_error',
    endpoint: '/api/filetree/createDocByParent',
    apiCode: -1,
    data: { reason },
  })
}

function createCallsSnapshot(fake) {
  return {
    lsNotebooks: fake.calls.lsNotebooks.length,
    querySql: fake.calls.querySql.length,
    listDocsByPath: fake.calls.listDocsByPath.length,
    createDocByParent: fake.calls.createDocByParent.length,
    version: fake.calls.version.length,
  }
}

const NO_CALLS = { lsNotebooks: 0, querySql: 0, listDocsByPath: 0, createDocByParent: 0, version: 0 }

/* ------------------------------- arguments ------------------------------- */

test('createCard rejects invalid titles and markdown before touching SiYuan or the destination', async () => {
  const { fake, notes, generatedCount } = setup({ config: { defaultDestination: '' } })
  const titleCases = [
    undefined, null, 42, {}, [],
    '', '   ', 'a'.repeat(513), '😀'.repeat(513),
    'line1\nline2', 'tab\there', 'nul\u0000here', 'del\u007fhere', '.', '..',
  ]
  for (const title of titleCases) {
    await captureNotesError(notes.createCard({ title, markdown: '# 正文' }), 'invalid_title')
  }
  const markdownCases = [
    [undefined, 'empty_markdown'], [null, 'empty_markdown'], [42, 'empty_markdown'], [{}, 'empty_markdown'],
    [[], 'empty_markdown'], ['', 'empty_markdown'], ['   ', 'empty_markdown'], [' \n\t ', 'empty_markdown'],
    ['a'.repeat(200001), 'markdown_too_long'],
  ]
  for (const [markdown, expectedCode] of markdownCases) {
    await captureNotesError(notes.createCard({ title: '合法标题', markdown }), expectedCode)
  }
  assert.deepEqual(createCallsSnapshot(fake), NO_CALLS)
  assert.equal(generatedCount(), 0)
})

test('createCard accepts titles up to 512 Unicode code points and keeps markdown verbatim', async () => {
  const { fake, notes } = setup()
  const title = '😀'.repeat(512)
  const markdown = '  保留首尾空白  \n\n- 一\n- 二\n'
  const result = await notes.createCard({ title: `${title}  `, markdown })
  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.equal(fake.calls.createDocByParent.length, 1)
  const payload = fake.calls.createDocByParent[0]
  assert.equal(payload.title.text, title)
  assert.equal(payload.markdown, markdown)
  assert.equal(payload.nameConditions[0].title, title)
  assert.equal(result.card.title, title)
})

test('createCard reports no_destination when neither the call nor the config supplies one', async () => {
  const { fake, notes, generatedCount } = setup({ config: { defaultDestination: '   ' } })
  const attempts = [
    { title: '卡片', markdown: '正文' },
    { title: '卡片', markdown: '正文', destination: undefined },
    { title: '卡片', markdown: '正文', destination: null },
    { title: '卡片', markdown: '正文', destination: 42 },
    { title: '卡片', markdown: '正文', destination: '' },
    { title: '卡片', markdown: '正文', destination: '   ' },
  ]
  for (const args of attempts) {
    const error = await captureNotesError(notes.createCard(args), 'no_destination')
    assert.match(error.message, /destination/)
    assert.match(error.message, /默认存放区域/)
  }
  assert.deepEqual(createCallsSnapshot(fake), NO_CALLS)
  assert.equal(generatedCount(), 0)
})

/* --------------------------- destination resolution --------------------------- */

test('default destination: creates a plain-title child with the full anti-duplicate payload', async () => {
  const { fake, notes, generatedCount } = setup({ config: { defaultDestination: `  ${IDS.parent}  ` } })
  const result = await notes.createCard({ title: '  新卡片  ', markdown: '# 标题\n\n正文' })

  assert.equal(generatedCount(), 1)
  assert.equal(fake.calls.lsNotebooks.length, 1)
  assert.equal(fake.calls.querySql.length, 1)
  assert.match(fake.calls.querySql[0], new RegExp(`type = 'd' AND id = '${IDS.parent}'`))
  assert.deepEqual(fake.calls.listDocsByPath, [{ notebook: NOTEBOOK.id, path: PARENT_PATH }])
  assert.deepEqual(fake.calls.createDocByParent, [{
    notebook: NOTEBOOK.id,
    parentID: IDS.parent,
    id: IDS.card,
    title: { format: 'plain', text: '新卡片' },
    markdown: '# 标题\n\n正文',
    nameConditions: [{ parentID: IDS.parent, title: '新卡片', expectedID: null }],
  }])
  assert.equal(fake.calls.createDocByParent[0].nameConditions[0].expectedID, null)
  assert.match(IDS.card, DOC_ID_RE)

  assert.deepEqual(result, {
    ok: true,
    created: true,
    card: {
      id: IDS.card,
      title: '新卡片',
      hpath: '/收集箱/新卡片',
      notebook: '知识库',
      notebook_id: NOTEBOOK.id,
      uri: `siyuan://blocks/${IDS.card}`,
    },
    parent: { id: IDS.parent, title: '收集箱', hpath: '/收集箱', notebook: '知识库', notebook_id: NOTEBOOK.id },
    destination_source: 'default',
  })
})

test('explicit document ID wins over the configured default and is marked explicit', async () => {
  const { fake, notes } = setup({
    config: { defaultDestination: IDS.parent2 },
    rows: [parentRow(), parent2Row()],
  })
  const result = await notes.createCard({ title: '显式卡片', markdown: '正文', destination: ` ${IDS.parent} ` })

  assert.equal(result.ok, true)
  assert.equal(result.destination_source, 'explicit')
  assert.equal(result.parent.id, IDS.parent)
  assert.equal(result.parent.title, '收集箱')
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.createDocByParent[0].parentID, IDS.parent)
  assert.equal(fake.calls.createDocByParent[0].notebook, NOTEBOOK.id)
  assert.deepEqual(fake.calls.listDocsByPath, [{ notebook: NOTEBOOK.id, path: PARENT_PATH }])
  // Only the explicit destination was looked up; the configured default was not resolved.
  assert.equal(fake.calls.querySql.length, 1)
  assert.equal(fake.calls.querySql[0].includes(IDS.parent2), false)
})

test('an explicit destination also works when no default is configured', async () => {
  const { notes } = setup({ config: { defaultDestination: '' } })
  const result = await notes.createCard({ title: '无默认也可', markdown: '正文', destination: IDS.parent })
  assert.equal(result.ok, true)
  assert.equal(result.destination_source, 'explicit')
  assert.equal(result.card.id, IDS.card)
})

test('explicit exact title resolves by content, including quoted and wrapped titles', async () => {
  {
    const { fake, notes } = setup({ config: { defaultDestination: '' } })
    const result = await notes.createCard({ title: '按标题', markdown: '正文', destination: '  收集箱  ' })
    assert.equal(result.parent.id, IDS.parent)
    assert.equal(result.destination_source, 'explicit')
    assert.equal(fake.calls.querySql.length, 1)
    assert.match(fake.calls.querySql[0], /AND content = '收集箱' ORDER BY updated DESC/)
    assert.equal(fake.calls.createDocByParent[0].parentID, IDS.parent)
    assert.equal(fake.calls.createDocByParent[0].notebook, NOTEBOOK.id)
  }
  {
    const { fake, notes } = setup({ config: { defaultDestination: '' } })
    const result = await notes.createCard({ title: '按书名号标题', markdown: '正文', destination: '《收集箱》' })
    assert.equal(result.parent.id, IDS.parent)
    // For each unwrapped variant the resolver tries content = X and then hpath = /X.
    assert.equal(fake.calls.querySql.length, 3)
    assert.match(fake.calls.querySql[0], /content = '《收集箱》'/)
    assert.match(fake.calls.querySql[1], /hpath = '\/《收集箱》'/)
    assert.match(fake.calls.querySql[2], /content = '收集箱'/)
    assert.equal(fake.calls.createDocByParent.length, 1)
  }
  {
    const title = "O'Reilly 笔记"
    const row = parentRow({ id: IDS.other, content: title, hpath: `/${title}`, path: `/${IDS.other}.sy` })
    const { fake, notes } = setup({ config: { defaultDestination: '' }, rows: [row] })
    const result = await notes.createCard({ title: '含引号的父文档', markdown: '正文', destination: title })
    assert.equal(result.parent.id, IDS.other)
    assert.equal(result.parent.title, title)
    assert.equal(result.destination_source, 'explicit')
    // One SQL string literal, with the embedded quote doubled.
    assert.ok(fake.calls.querySql[0].includes("content = 'O''Reilly 笔记'"))
  }
})

test('explicit hpath resolves with or without its leading slash', async () => {
  const target = parentRow({
    id: IDS.other, content: '项目计划', hpath: '/收集箱/项目计划', path: `/${IDS.other}.sy`, updated: 50,
  })
  for (const destination of ['/收集箱/项目计划', '收集箱/项目计划']) {
    const { fake, notes } = setup({ config: { defaultDestination: '' }, rows: [parentRow(), target] })
    const result = await notes.createCard({ title: '按 hpath', markdown: '正文', destination })
    assert.equal(result.ok, true)
    assert.equal(result.parent.id, IDS.other)
    assert.equal(result.parent.hpath, '/收集箱/项目计划')
    assert.equal(result.parent.title, '项目计划')
    assert.equal(result.destination_source, 'explicit')
    assert.equal(fake.calls.createDocByParent.length, 1)
    assert.equal(fake.calls.createDocByParent[0].parentID, IDS.other)
    assert.deepEqual(fake.calls.listDocsByPath, [{ notebook: NOTEBOOK.id, path: `/${IDS.other}.sy` }])
    if (destination.startsWith('/')) {
      assert.equal(fake.calls.querySql.length, 1)
      assert.match(fake.calls.querySql[0], /AND hpath = '\/收集箱\/项目计划'/)
    } else {
      assert.equal(fake.calls.querySql.length, 2)
      assert.match(fake.calls.querySql[0], /AND content = '收集箱\/项目计划'/)
      assert.match(fake.calls.querySql[1], /AND hpath = '\/收集箱\/项目计划'/)
    }
  }
})

test('an ambiguous title returns candidates and never lists children or creates', async () => {
  const first = parentRow({ id: IDS.ambigA, box: NOTEBOOK.id, content: '项目计划', hpath: '/项目计划', path: `/${IDS.ambigA}.sy`, updated: 300 })
  const second = parentRow({ id: IDS.ambigB, box: OTHER_NOTEBOOK.id, content: '项目计划', hpath: '/项目计划', path: `/${IDS.ambigB}.sy`, updated: 200 })
  const { fake, notes, generatedCount } = setup({
    config: { defaultDestination: '' },
    notebooks: [NOTEBOOK, OTHER_NOTEBOOK],
    rows: [first, second],
  })
  const error = await captureNotesError(
    notes.createCard({ title: '歧义卡片', markdown: '正文', destination: '项目计划' }),
    'destination_ambiguous',
  )
  assert.match(error.message, /项目计划/)
  assert.deepEqual(error.details.candidates, [
    publicArea(first, NOTEBOOK),
    publicArea(second, OTHER_NOTEBOOK),
  ])
  for (const candidate of error.details.candidates) {
    assert.deepEqual(Object.keys(candidate).sort(), ['hpath', 'id', 'notebook', 'notebook_id', 'title'])
  }
  assert.deepEqual(createCallsSnapshot(fake), {
    lsNotebooks: 1, querySql: 1, listDocsByPath: 0, createDocByParent: 0, version: 0,
  })
  assert.equal(generatedCount(), 0)
})

test('a missing destination reports destination_not_found with optional search candidates', async () => {
  const { fake, notes, generatedCount } = setup({ config: { defaultDestination: '' } })
  const error = await captureNotesError(
    notes.createCard({ title: '卡片', markdown: '正文', destination: '根本不存在的文档' }),
    'destination_not_found',
  )
  assert.match(error.message, /根本不存在的文档/)
  assert.equal(Object.hasOwn(error.details, 'candidates'), false)
  // content equality, hpath equality, then a LIKE suggestion search.
  assert.equal(fake.calls.querySql.length, 3)
  assert.equal(fake.calls.createDocByParent.length, 0)
  assert.equal(fake.calls.listDocsByPath.length, 0)
  assert.equal(generatedCount(), 0)
})

test('a closed notebook is rejected for both ID and title destinations with no create attempt', async () => {
  const closedRow = parentRow({
    id: IDS.other, box: CLOSED_NOTEBOOK.id, content: '旧计划', hpath: '/归档/旧计划', path: `/${IDS.other}.sy`,
  })
  for (const destination of [IDS.other, '旧计划', '/归档/旧计划']) {
    const { fake, notes, generatedCount } = setup({
      config: { defaultDestination: '' },
      notebooks: [NOTEBOOK, CLOSED_NOTEBOOK],
      rows: [parentRow(), closedRow],
    })
    const error = await captureNotesError(
      notes.createCard({ title: '不能写入', markdown: '正文', destination }),
      'notebook_unavailable',
    )
    assert.match(error.message, /归档/)
    assert.deepEqual(error.details.destination, {
      id: IDS.other, title: '旧计划', hpath: '/归档/旧计划', notebook: '归档', notebook_id: CLOSED_NOTEBOOK.id,
    })
    assert.equal(fake.calls.createDocByParent.length, 0)
    assert.equal(fake.calls.listDocsByPath.length, 0)
    assert.equal(generatedCount(), 0)
  }
})

test('a document whose notebook is absent from lsNotebooks is treated as unavailable', async () => {
  const orphan = parentRow({ id: IDS.other, box: 'nb-ghost', content: '幽灵文档', hpath: '/幽灵文档', path: `/${IDS.other}.sy` })
  const { fake, notes } = setup({ config: { defaultDestination: IDS.other }, rows: [orphan] })
  const error = await captureNotesError(notes.createCard({ title: '卡片', markdown: '正文' }), 'notebook_unavailable')
  assert.equal(error.details.destination.notebook, '')
  assert.equal(error.details.destination.notebook_id, 'nb-ghost')
  assert.equal(fake.calls.createDocByParent.length, 0)
})

/* ------------------------------ duplicate guard ------------------------------ */

test('an existing immediate child with the same title blocks creation via listDocsByPath', async () => {
  const existingChild = makeChild({ id: IDS.existing, name: '已有卡片', path: `/${IDS.existing}.sy` })
  const { fake, notes, generatedCount } = setup({
    children: { [childKey(NOTEBOOK.id, PARENT_PATH)]: [existingChild] },
  })
  const error = await captureNotesError(
    notes.createCard({ title: '  已有卡片  ', markdown: '# 不该写入' }),
    'duplicate_title',
  )
  assert.match(error.message, /已有卡片/)
  // Wording is intentionally not frozen; it must still tell the caller that nothing was created or changed.
  assert.match(error.message, /重复创建/)
  assert.match(error.message, /未修改原文档/)
  assert.deepEqual(error.details.existing, {
    id: IDS.existing,
    title: '已有卡片',
    hpath: '/收集箱/已有卡片',
    notebook: '知识库',
    notebook_id: NOTEBOOK.id,
  })
  assert.equal(fake.calls.listDocsByPath.length, 1)
  assert.deepEqual(fake.calls.listDocsByPath[0], { notebook: NOTEBOOK.id, path: PARENT_PATH })
  assert.equal(fake.calls.createDocByParent.length, 0)
  assert.deepEqual(fake.calls.createDocByParent, [])
  assert.equal(generatedCount(), 0)
})

test('duplicate detection only considers immediate children of the chosen parent', async () => {
  // Same title exists under another parent and as a grandchild-shaped entry elsewhere.
  const { fake, notes } = setup({
    rows: [parentRow(), parent2Row()],
    children: {
      [childKey(NOTEBOOK.id, PARENT2_PATH)]: [makeChild({ id: IDS.other, name: '共享标题' })],
      [childKey(OTHER_NOTEBOOK.id, PARENT_PATH)]: [makeChild({ id: IDS.existing, name: '共享标题' })],
    },
  })
  const result = await notes.createCard({ title: '共享标题', markdown: '正文' })
  assert.equal(result.ok, true)
  assert.equal(result.parent.id, IDS.parent)
  assert.equal(fake.calls.listDocsByPath.length, 1)
  assert.equal(fake.calls.listDocsByPath[0].path, PARENT_PATH)
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.createDocByParent[0].parentID, IDS.parent)
})

test('a different title under the same parent is still allowed', async () => {
  const { fake, notes } = setup({
    generateIds: [IDS.card, IDS.card2],
    children: { [childKey(NOTEBOOK.id, PARENT_PATH)]: [makeChild({ id: IDS.existing, name: '另一张卡片' })] },
  })
  const result = await notes.createCard({ title: '新卡片', markdown: '正文' })
  assert.equal(result.ok, true)
  assert.equal(result.card.id, IDS.card)
  assert.equal(fake.calls.createDocByParent.length, 1)
})

test('a just-created child is visible immediately: a repeat call is rejected without a second create', async () => {
  const { fake, notes, generatedCount } = setup({ generateIds: [IDS.card, IDS.card2] })
  const first = await notes.createCard({ title: '新卡片', markdown: '第一版' })
  assert.equal(first.ok, true)
  assert.equal(first.card.id, IDS.card)

  const secondError = await captureNotesError(notes.createCard({ title: '新卡片', markdown: '第二版' }), 'duplicate_title')
  assert.equal(secondError.details.existing.id, IDS.card)
  assert.equal(secondError.details.existing.title, '新卡片')
  assert.equal(secondError.details.existing.hpath, '/收集箱/新卡片')
  assert.equal(fake.calls.listDocsByPath.length, 2)
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.createDocByParent[0].markdown, '第一版')
  assert.equal(generatedCount(), 1)
  assert.equal(fake.childrenOf(NOTEBOOK.id, PARENT_PATH).length, 1)
})

/* ------------------------------ retry / conflict ------------------------------ */

test('documentIDConflict retries with fresh IDs (max 3 attempts) and succeeds on the third', async () => {
  const conflict = () => siyuanFailure('documentIDConflict')
  const { fake, notes, generatedCount } = setup({
    generateIds: [IDS.card, IDS.card2, IDS.card3],
    createResponses: [{ throws: conflict() }, { throws: conflict() }, {}],
  })
  const result = await notes.createCard({ title: '重试卡片', markdown: '正文' })

  assert.equal(result.ok, true)
  assert.equal(result.card.id, IDS.card3)
  assert.equal(result.card.uri, `siyuan://blocks/${IDS.card3}`)
  assert.equal(fake.calls.createDocByParent.length, 3)
  assert.deepEqual(fake.calls.createDocByParent.map((payload) => payload.id), [IDS.card, IDS.card2, IDS.card3])
  assert.equal(fake.calls.listDocsByPath.length, 1)
  assert.equal(generatedCount(), 3)
  const [first, second, third] = fake.calls.createDocByParent
  assert.deepEqual({ ...first, id: 'x' }, { ...third, id: 'x' })
  assert.deepEqual({ ...second, id: 'x' }, { ...third, id: 'x' })
  assert.equal(fake.childrenOf(NOTEBOOK.id, PARENT_PATH).length, 1)
})

test('three documentIDConflict failures surface creation_failed with the reason', async () => {
  const { fake, notes, generatedCount } = setup({
    generateIds: [IDS.card, IDS.card2, IDS.card3],
    createResponses: [
      { throws: siyuanFailure('documentIDConflict') },
      { throws: siyuanFailure('documentIDConflict') },
      { throws: siyuanFailure('documentIDConflict') },
    ],
  })
  const error = await captureNotesError(notes.createCard({ title: '冲突卡片', markdown: '正文' }), 'creation_failed')
  assert.equal(error.details.reason, 'documentIDConflict')
  assert.match(error.message, /documentIDConflict/)
  assert.equal(fake.calls.createDocByParent.length, 3)
  assert.equal(generatedCount(), 3)
  assert.equal(fake.childrenOf(NOTEBOOK.id, PARENT_PATH).length, 0)
})

test('planChanged maps to duplicate_title when the follow-up child listing now shows the title', async () => {
  const { fake, notes, generatedCount } = setup({
    createHook: ({ index, fake: self }) => {
      if (index === 0) {
        self.addChild(NOTEBOOK.id, PARENT_PATH, makeChild({ id: IDS.card2, name: '并发卡片' }))
        throw siyuanFailure('planChanged', '思源返回错误：document name plan changed')
      }
    },
  })
  const error = await captureNotesError(notes.createCard({ title: '并发卡片', markdown: '正文' }), 'duplicate_title')
  assert.deepEqual(error.details.existing, {
    id: IDS.card2,
    title: '并发卡片',
    hpath: '/收集箱/并发卡片',
    notebook: '知识库',
    notebook_id: NOTEBOOK.id,
  })
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.listDocsByPath.length, 2)
  assert.equal(generatedCount(), 1)
})

test('planChanged maps to duplicate_title from the message when no child is listed', async () => {
  const { fake, notes } = setup({
    createResponses: [{ throws: siyuanFailure('planChanged', '思源返回错误：document name matches changed') }],
  })
  const error = await captureNotesError(notes.createCard({ title: '被占用的名字', markdown: '正文' }), 'duplicate_title')
  assert.equal(Object.hasOwn(error.details, 'existing'), false)
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.listDocsByPath.length, 2)
})

test('planChanged with a follow-up lookup failure becomes creation_failed rather than a duplicate claim', async () => {
  const normalError = siyuanFailure('planChanged', '思源返回错误：plan changed unexpectedly')
  const { fake, notes } = setup({
    createResponses: [{ throws: normalError }],
    fail: { listDocsByPath: [undefined, new Error('listing failed')] },
  })
  const error = await captureNotesError(notes.createCard({ title: '无法确认', markdown: '正文' }), 'creation_failed')
  assert.equal(error.details.reason, 'planChanged')
  assert.equal(Object.hasOwn(error.details, 'existing'), false)
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(fake.calls.listDocsByPath.length, 2)
})

test('other kernel rejection reasons map to precise NotesErrors or pass SiYuanError through', async () => {
  {
    const { notes } = setup({ createResponses: [{ throws: siyuanFailure('invalidTitle', '思源返回错误：bad title') }] })
    const error = await captureNotesError(notes.createCard({ title: '坏标题', markdown: '正文' }), 'invalid_title')
    assert.equal(error.details.reason, 'invalidTitle')
  }
  {
    const { notes } = setup({ createResponses: [{ throws: siyuanFailure('parentUnavailable') }] })
    const error = await captureNotesError(notes.createCard({ title: '父文档不可用', markdown: '正文' }), 'destination_unavailable')
    assert.equal(error.details.reason, 'parentUnavailable')
  }
  {
    const { notes } = setup({ createResponses: [{ throws: siyuanFailure('someNewReason', 'kernel said no') }] })
    const error = await captureNotesError(notes.createCard({ title: '其他错误', markdown: '正文' }), 'creation_failed')
    assert.equal(error.details.reason, 'someNewReason')
    assert.match(error.message, /kernel said no/)
  }
  for (const reason of ['writeFailed', 'unknown']) {
    const original = siyuanFailure(reason, `kernel failure: ${reason}`)
    const { fake, notes, generatedCount } = setup({ createResponses: [{ throws: original }] })
    await assert.rejects(notes.createCard({ title: '原样抛出', markdown: '正文' }), (error) => {
      assert.ok(error instanceof SiYuanError, `reason ${reason} should pass through as SiYuanError`)
      assert.equal(error, original)
      assert.equal(error.code, 'api_error')
      return true
    })
    assert.equal(fake.calls.createDocByParent.length, 1)
    assert.equal(generatedCount(), 1)
  }
})

test('a non-SiYuan transport error from createDocByParent is not retried or disguised', async () => {
  const boom = new Error('boom, not a SiYuanError')
  const { fake, notes, generatedCount } = setup({ createResponses: [{ throws: boom }] })
  await assert.rejects(notes.createCard({ title: '异常', markdown: '正文' }), (error) => {
    assert.equal(error, boom)
    return true
  })
  assert.equal(fake.calls.createDocByParent.length, 1)
  assert.equal(generatedCount(), 1)
})

/* ------------------------------ result shapes ------------------------------ */

test('createCard uses server-returned document metadata when present and falls back sensibly otherwise', async () => {
  {
    const { fake, notes } = setup({
      createResponses: [{
        result: { document: { id: IDS.card, title: { text: '服务端标题' }, displayPath: '/收集箱/服务端路径' } },
      }],
    })
    // card.id comes from a string result or a top-level result.id; otherwise the generated ID is used.
    // Title and hpath, when present, come from result.document.
    const result = await notes.createCard({ title: '请求标题', markdown: '正文' })
    assert.equal(result.card.id, IDS.card)
    assert.equal(result.card.title, '服务端标题')
    assert.equal(result.card.hpath, '/收集箱/服务端路径')
    assert.equal(result.card.uri, `siyuan://blocks/${IDS.card}`)
    assert.equal(fake.calls.createDocByParent[0].id, IDS.card)
  }
  {
    // A top-level result.id is honoured even when it differs from the requested id.
    const { notes } = setup({ createResponses: [{ result: { id: IDS.other } }] })
    const result = await notes.createCard({ title: '顶层 ID', markdown: '正文' })
    assert.equal(result.card.id, IDS.other)
    assert.equal(result.card.uri, `siyuan://blocks/${IDS.other}`)
  }
  {
    const { notes } = setup({ createResponses: [{ result: { document: { hpath: '/自定义/hpath' } } }] })
    const result = await notes.createCard({ title: '请求标题', markdown: '正文' })
    assert.equal(result.card.id, IDS.card)
    assert.equal(result.card.title, '请求标题')
    assert.equal(result.card.hpath, '/自定义/hpath')
  }
  {
    const { notes } = setup({ createResponses: [{ result: IDS.other }] })
    const result = await notes.createCard({ title: '字符串结果', markdown: '正文' })
    assert.equal(result.card.id, IDS.other)
    assert.equal(result.card.title, '字符串结果')
    assert.equal(result.card.hpath, '/收集箱/字符串结果')
  }
  {
    const { notes } = setup({ createResponses: [{ result: null }] })
    const result = await notes.createCard({ title: '空结果', markdown: '正文' })
    assert.equal(result.card.id, IDS.card)
    assert.equal(result.card.title, '空结果')
    assert.equal(result.card.hpath, '/收集箱/空结果')
  }
})

/* ------------------------------- node IDs ------------------------------- */

test('generateNodeId builds the 14-digit timestamp plus a 7-character suffix', () => {
  const random = [0, 1, 25, 26, 35, 10, 11]
  let index = 0
  const generated = generateNodeId(new Date(2026, 0, 2, 3, 4, 5), () => random[index++])
  assert.equal(generated, '20260102030405-abz09kl')
  assert.match(generated, DOC_ID_RE)
  assert.match(generateNodeId(new Date(2026, 5, 15, 12, 30, 45)), /^20260615123045-[a-z0-9]{7}$/)
})
