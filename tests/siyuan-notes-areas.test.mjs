import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NotesError, SiYuanNotes } from '../lib/siyuan-notes.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import {
  CLOSED_NOTEBOOK,
  FakeSiYuanClient,
  IDS,
  NOTEBOOK,
  OTHER_NOTEBOOK,
  makeNotebook,
  makeRow,
} from './helpers/fake-siyuan.mjs'

const BASE = 'http://127.0.0.1:6806'

function setup(options = {}) {
  const {
    config = { defaultDestination: '' },
    notebooks = [NOTEBOOK],
    rows = [],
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
  return { fake, notes }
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
  assert.equal(caught.code, expectedCode)
  return caught
}

function area(row, notebook) {
  return {
    id: row.id,
    title: row.content,
    hpath: row.hpath,
    notebook: notebook.name,
    notebook_id: notebook.id,
  }
}

const exactRow = makeRow({
  id: IDS.parent, box: NOTEBOOK.id, content: '卡片', hpath: '/卡片', path: `/${IDS.parent}.sy`, updated: 10,
})
const searchRows = [
  exactRow,
  makeRow({ id: IDS.ambigA, box: OTHER_NOTEBOOK.id, content: '卡片模板', hpath: '/卡片模板', path: `/${IDS.ambigA}.sy`, updated: 700 }),
  makeRow({ id: IDS.ambigB, box: NOTEBOOK.id, content: '卡片笔记方法', hpath: '/卡片笔记方法', path: `/${IDS.ambigB}.sy`, updated: 500 }),
  makeRow({ id: IDS.other, box: NOTEBOOK.id, content: '卡片盒', hpath: '/卡片盒', path: `/${IDS.other}.sy`, updated: 400 }),
  makeRow({ id: IDS.card, box: NOTEBOOK.id, content: '我的卡片', hpath: '/我的卡片', path: `/${IDS.card}.sy`, updated: 800 }),
  makeRow({ id: IDS.card2, box: NOTEBOOK.id, content: '项目索引', hpath: '/卡片/索引', path: `/${IDS.card2}.sy`, updated: 900 }),
  makeRow({ id: IDS.card3, box: CLOSED_NOTEBOOK.id, content: '卡片', hpath: '/卡片', path: `/${IDS.card3}.sy`, updated: 999 }),
  makeRow({ id: '20260101000006-nomatch1', box: NOTEBOOK.id, content: '无关文档', hpath: '/无关文档', path: '/20260101000006-nomatch1.sy', updated: 1000 }),
]

/* -------------------------------- listAreas -------------------------------- */

test('listAreas(query) ranks exact title first, then prefix, substring, and hpath-only matches', async () => {
  const { fake, notes } = setup({ notebooks: [NOTEBOOK, OTHER_NOTEBOOK, CLOSED_NOTEBOOK], rows: searchRows })
  const result = await notes.listAreas({ query: '  卡片  ' })

  assert.equal(result.ok, true)
  assert.equal(result.default_area, null)
  assert.equal(result.default_problem.code, 'no_destination')
  assert.deepEqual(result.areas.map((item) => item.title), [
    '卡片', '卡片模板', '卡片笔记方法', '卡片盒', '我的卡片', '项目索引',
  ])
  // Exact title is old (updated 10) yet still wins over every newer partial match.
  const titlesById = new Map(searchRows.map((row) => [row.id, row.content]))
  for (const item of result.areas) assert.equal(item.title, titlesById.get(item.id))
  // Closed notebook and non-matching rows are absent.
  assert.equal(result.areas.some((item) => item.notebook_id === CLOSED_NOTEBOOK.id), false)
  assert.equal(result.areas.some((item) => item.title === '无关文档'), false)
  for (const item of result.areas) {
    assert.deepEqual(Object.keys(item).sort(), ['hpath', 'id', 'notebook', 'notebook_id', 'title'])
  }
  // A single LIKE search over only the open notebooks.
  assert.equal(fake.calls.querySql.length, 1)
  const sql = fake.calls.querySql[0]
  assert.match(sql, /content LIKE '%卡片%' ESCAPE '\\' OR hpath LIKE '%卡片%' ESCAPE '\\'/)
  assert.ok(sql.includes(`box IN ('${NOTEBOOK.id}', '${OTHER_NOTEBOOK.id}')`))
  assert.equal(sql.includes(CLOSED_NOTEBOOK.id), false)
  assert.ok(sql.includes('ORDER BY updated DESC LIMIT 200'))
})

test('listAreas(query) is case-insensitive for ASCII and still puts an exact title first', async () => {
  const rows = [
    makeRow({ id: IDS.parent, box: NOTEBOOK.id, content: 'Inbox', hpath: '/Inbox', updated: 5 }),
    makeRow({ id: IDS.other, box: NOTEBOOK.id, content: 'inbox archive', hpath: '/inbox archive', updated: 500 }),
    makeRow({ id: IDS.ambigA, box: OTHER_NOTEBOOK.id, content: 'My INBOX notes', hpath: '/My INBOX notes', updated: 900 }),
  ]
  const { notes } = setup({ notebooks: [NOTEBOOK, OTHER_NOTEBOOK], rows })
  const result = await notes.listAreas({ query: 'INBOX' })
  assert.deepEqual(result.areas.map((item) => item.title), ['Inbox', 'inbox archive', 'My INBOX notes'])
})

test('listAreas(query, limit) slices the ranked candidates', async () => {
  const { notes } = setup({ notebooks: [NOTEBOOK, OTHER_NOTEBOOK, CLOSED_NOTEBOOK], rows: searchRows })
  const result = await notes.listAreas({ query: '卡片', limit: 2 })
  assert.deepEqual(result.areas.map((item) => item.title), ['卡片', '卡片模板'])
})

test('listAreas without a query lists the most recently updated open documents up to the clamped limit', async () => {
  {
    const { fake, notes } = setup({
      config: { defaultDestination: IDS.parent },
      notebooks: [NOTEBOOK, OTHER_NOTEBOOK, CLOSED_NOTEBOOK],
      rows: searchRows,
    })
    const result = await notes.listAreas({})
    // Default limit is 12; all 7 open rows fit, newest first, closed notebook excluded.
    assert.equal(result.areas.length, 7)
    assert.deepEqual(result.areas.map((item) => item.title), [
      '无关文档', '项目索引', '我的卡片', '卡片模板', '卡片笔记方法', '卡片盒', '卡片',
    ])
    assert.deepEqual(result.default_area, area(exactRow, NOTEBOOK))
    assert.equal(Object.hasOwn(result, 'default_problem'), false)
    // One listing query plus one ID lookup for the default destination.
    assert.equal(fake.calls.querySql.length, 2)
    assert.equal(fake.calls.querySql[0].includes('LIKE'), false)
    assert.ok(fake.calls.querySql[0].includes(`box IN ('${NOTEBOOK.id}', '${OTHER_NOTEBOOK.id}')`))
    assert.match(fake.calls.querySql[0], /ORDER BY updated DESC LIMIT 12$/)
    assert.match(fake.calls.querySql[1], new RegExp(`id = '${IDS.parent}'`))
  }
  {
    const { fake, notes } = setup({
      notebooks: [NOTEBOOK, OTHER_NOTEBOOK, CLOSED_NOTEBOOK],
      rows: searchRows,
    })
    const result = await notes.listAreas({ limit: 3 })
    assert.deepEqual(result.areas.map((item) => item.title), ['无关文档', '项目索引', '我的卡片'])
    assert.match(fake.calls.querySql[0], /ORDER BY updated DESC LIMIT 3$/)
  }
})

test('listAreas clamps limit into 1..30 and falls back to 12 for non-finite or non-number input', async () => {
  const cases = [
    [{ limit: 0 }, 1], [{ limit: -5 }, 1], [{ limit: 999 }, 30], [{ limit: 2.9 }, 2],
    [{ limit: '5' }, 12], [{ limit: Number.NaN }, 12], [{ limit: Infinity }, 12], [{}, 12], [{ limit: null }, 12],
  ]
  for (const [args, expected] of cases) {
    const { fake, notes } = setup({ rows: [exactRow] })
    const result = await notes.listAreas(args)
    assert.equal(result.areas.length, 1, `args ${JSON.stringify(args)}`)
    assert.match(fake.calls.querySql[0], new RegExp(`ORDER BY updated DESC LIMIT ${expected}$`), `args ${JSON.stringify(args)}`)
  }
})

test('listAreas escapes LIKE wildcards and quotes so a query is matched literally', async () => {
  const rows = [
    makeRow({ id: IDS.parent, content: '50%完成', hpath: '/50%完成', updated: 30 }),
    makeRow({ id: IDS.ambigA, content: '50元完成', hpath: '/50元完成', updated: 20 }),
    makeRow({ id: IDS.ambigB, content: 'A_B', hpath: '/A_B', updated: 10 }),
    makeRow({ id: IDS.other, content: 'AXB', hpath: '/AXB', updated: 5 }),
    makeRow({ id: IDS.card, content: 'A_B说明', hpath: '/A_B说明', updated: 15 }),
    makeRow({ id: IDS.card2, content: 'C\\D 笔记', hpath: '/C\\D 笔记', updated: 8 }),
    makeRow({ id: IDS.card3, content: "O'Reilly 指南", hpath: "/O'Reilly 指南", updated: 7 }),
  ]
  {
    const { fake, notes } = setup({ rows })
    const result = await notes.listAreas({ query: '50%' })
    assert.deepEqual(result.areas.map((item) => item.title), ['50%完成'])
    assert.ok(fake.calls.querySql[0].includes("LIKE '%50\\%%' ESCAPE '\\'"))
  }
  {
    const { notes } = setup({ rows })
    const result = await notes.listAreas({ query: 'A_B' })
    assert.deepEqual(result.areas.map((item) => item.title), ['A_B', 'A_B说明'])
  }
  {
    const { notes } = setup({ rows })
    const result = await notes.listAreas({ query: 'C\\D' })
    assert.deepEqual(result.areas.map((item) => item.title), ['C\\D 笔记'])
  }
  {
    const { fake, notes } = setup({ rows })
    const result = await notes.listAreas({ query: "O'Reilly" })
    assert.deepEqual(result.areas.map((item) => item.title), ["O'Reilly 指南"])
    assert.ok(fake.calls.querySql[0].includes("LIKE '%O''Reilly%' ESCAPE '\\'"))
  }
  {
    const { notes } = setup({ rows })
    const result = await notes.listAreas({ query: "%' OR 1=1 --" })
    assert.deepEqual(result.areas, [])
  }
})

test('listAreas excludes closed notebooks even when they are the only source of matches', async () => {
  const closedOnly = makeRow({ id: IDS.card3, box: CLOSED_NOTEBOOK.id, content: '卡片', hpath: '/卡片', updated: 999 })
  {
    const { fake, notes } = setup({ notebooks: [NOTEBOOK, CLOSED_NOTEBOOK], rows: [closedOnly] })
    const result = await notes.listAreas({ query: '卡片' })
    assert.deepEqual(result.areas, [])
    assert.equal(fake.calls.querySql.length, 1)
    assert.ok(fake.calls.querySql[0].includes(`box IN ('${NOTEBOOK.id}')`))
    assert.equal(fake.calls.querySql[0].includes(CLOSED_NOTEBOOK.id), false)
  }
  {
    const { fake, notes } = setup({ notebooks: [CLOSED_NOTEBOOK], rows: [closedOnly] })
    const result = await notes.listAreas({ query: '卡片' })
    assert.deepEqual(result.areas, [])
    // No open notebook means there is nothing to query for the listing at all.
    assert.equal(fake.calls.querySql.length, 0)
  }
})

test('listAreas rejects an over-long query and accepts one at the 200 code point boundary', async () => {
  {
    const { fake, notes } = setup({ rows: [exactRow] })
    await captureNotesError(notes.listAreas({ query: 'x'.repeat(201) }), 'query_too_long')
    await captureNotesError(notes.listAreas({ query: '😀'.repeat(201) }), 'query_too_long')
    assert.equal(fake.calls.lsNotebooks.length, 0)
    assert.equal(fake.calls.querySql.length, 0)
  }
  {
    const { notes } = setup({ rows: [exactRow] })
    const result = await notes.listAreas({ query: '😀'.repeat(200) })
    assert.equal(result.ok, true)
    assert.deepEqual(result.areas, [])
  }
})

test('listAreas reports default-area resolution failures in default_problem while still returning search results', async () => {
  {
    const { notes } = setup({ rows: [makeRow({ id: IDS.parent, content: '收件箱', hpath: '/收件箱' })] })
    const result = await notes.listAreas({ query: '收件箱' })
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'no_destination')
    assert.equal(result.default_problem.message.includes('默认存放区域'), true)
    assert.equal(result.areas.length, 1)
  }
  {
    const { notes } = setup({ config: { defaultDestination: '20990101000000-missing' }, rows: [exactRow] })
    const result = await notes.listAreas({ query: '卡片' })
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'destination_not_found')
    assert.match(result.default_problem.message, /20990101000000-missing/)
    assert.equal(Object.hasOwn(result.default_problem, 'candidates'), false)
    assert.equal(result.areas.length, 1)
    assert.equal(result.areas[0].title, '卡片')
  }
  {
    const first = makeRow({ id: IDS.ambigA, box: NOTEBOOK.id, content: '同名文档', hpath: '/同名文档', path: `/${IDS.ambigA}.sy`, updated: 20 })
    const second = makeRow({ id: IDS.ambigB, box: OTHER_NOTEBOOK.id, content: '同名文档', hpath: '/同名文档', path: `/${IDS.ambigB}.sy`, updated: 10 })
    const { fake, notes } = setup({
      config: { defaultDestination: '同名文档' },
      notebooks: [NOTEBOOK, OTHER_NOTEBOOK],
      rows: [first, second],
    })
    const result = await notes.listAreas({})
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'destination_ambiguous')
    assert.deepEqual(result.default_problem.candidates, [area(first, NOTEBOOK), area(second, OTHER_NOTEBOOK)])
    assert.equal(result.areas.length, 2)
    assert.equal(result.areas.some((item) => item.notebook_closed !== undefined || item.path !== undefined), false)
    // The search used the open boxes; default resolution used = content; the suggestion lookup was not needed.
    assert.equal(fake.calls.querySql.length, 2)
  }
  {
    const closedRow = makeRow({ id: IDS.other, box: CLOSED_NOTEBOOK.id, content: '旧文档', hpath: '/旧文档', updated: 50 })
    const { notes } = setup({
      config: { defaultDestination: IDS.other },
      notebooks: [NOTEBOOK, CLOSED_NOTEBOOK],
      rows: [exactRow, closedRow],
    })
    const result = await notes.listAreas({})
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'notebook_unavailable')
    assert.equal(result.default_problem.destination.id, IDS.other)
    assert.equal(result.default_problem.destination.notebook, '归档')
    assert.deepEqual(result.areas.map((item) => item.title), ['卡片'])
  }
})

/* ------------------------------ checkConnection ------------------------------ */

test('checkConnection reports the version, resolved default area, and no problem on success', async () => {
  const { fake, notes } = setup({
    config: { defaultDestination: ` ${IDS.parent} ` },
    rows: [exactRow],
    notebooks: [NOTEBOOK, CLOSED_NOTEBOOK],
    version: '3.9.1',
  })
  const result = await notes.checkConnection()
  assert.deepEqual(result, {
    connected: true,
    version: '3.9.1',
    default_area: area(exactRow, NOTEBOOK),
    default_problem: null,
  })
  assert.equal(fake.calls.version.length, 1)
  assert.equal(fake.calls.lsNotebooks.length, 1)
  assert.equal(fake.calls.querySql.length, 1)
  assert.equal(fake.calls.listDocsByPath.length, 0)
  assert.equal(fake.calls.createDocByParent.length, 0)
})

test('checkConnection without a default area succeeds and reports default_problem=no_destination', async () => {
  const { fake, notes } = setup({ config: { defaultDestination: '   ' }, version: '3.9.1' })
  const result = await notes.checkConnection()
  assert.equal(result.connected, true)
  assert.equal(result.version, '3.9.1')
  assert.equal(result.default_area, null)
  assert.equal(result.default_problem.code, 'no_destination')
  assert.equal(typeof result.default_problem.message, 'string')
  // It must not need to enumerate notebooks or query when no default is configured.
  assert.equal(fake.calls.lsNotebooks.length, 0)
  assert.equal(fake.calls.querySql.length, 0)
})

test('checkConnection turns NotesError resolution failures into default_problem, not a failed connection', async () => {
  {
    const { notes } = setup({ config: { defaultDestination: '20990101000000-missing' }, rows: [exactRow], version: '3.9.1' })
    const result = await notes.checkConnection()
    assert.equal(result.connected, true)
    assert.equal(result.version, '3.9.1')
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'destination_not_found')
    assert.match(result.default_problem.message, /20990101000000-missing/)
  }
  {
    const closedRow = makeRow({ id: IDS.other, box: CLOSED_NOTEBOOK.id, content: '旧文档', hpath: '/旧文档', updated: 50 })
    const { notes } = setup({
      config: { defaultDestination: '旧文档' },
      notebooks: [NOTEBOOK, CLOSED_NOTEBOOK],
      rows: [closedRow],
      version: '3.9.1',
    })
    const result = await notes.checkConnection()
    assert.equal(result.connected, true)
    assert.equal(result.default_area, null)
    assert.equal(result.default_problem.code, 'notebook_unavailable')
  }
})

test('checkConnection propagates transport failures from version()', async () => {
  const offline = new SiYuanError('无法连接思源内核（http://127.0.0.1:6806）。', {
    code: 'unreachable', endpoint: '/api/system/version', cause: new TypeError('fetch failed'),
  })
  const { fake, notes } = setup({
    config: { defaultDestination: IDS.parent },
    rows: [exactRow],
    fail: { version: offline },
  })
  await assert.rejects(notes.checkConnection(), (error) => {
    assert.equal(error, offline)
    assert.equal(error.code, 'unreachable')
    return true
  })
  assert.equal(fake.calls.lsNotebooks.length, 0)
  assert.equal(fake.calls.querySql.length, 0)
})
