import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NotesError } from '../lib/siyuan-notes.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import { IDS } from './helpers/fake-siyuan.mjs'
import { formatLocalDate, formatLocalDateTime } from '../lib/card-options.js'
import { FIXED_NOW, setupFeatureEnv } from './helpers/feature-env.mjs'

async function captureError(promise, code) {
  let caught
  try { await promise } catch (error) { caught = error }
  assert.ok(caught instanceof NotesError, `expected NotesError(${code}), got ${caught}`)
  assert.equal(caught.code, code)
  return caught
}

test('save_card applies native tags and configured custom properties and returns what SiYuan actually stored', async (t) => {
  const env = setupFeatureEnv(t)
  const result = await env.notes.createCard({
    title: '元数据卡片',
    markdown: '# 正文',
    tags: ['摘录', '待整理'],
    properties: { 类型: '想法', 'next-review': '2026-12-31', 来源类型: '网页' },
  })
  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.equal(result.operation_id, 'op-test-1')
  assert.deepEqual(result.tags, ['摘录', '待整理'])
  assert.deepEqual(result.properties, { type: '想法', 'source-type': '网页', 'next-review': '2026-12-31' })
  assert.deepEqual(env.fake.calls.createDocByParent[0].markdown, '# 正文')
  assert.deepEqual(env.fake.calls.setBlockAttrs, [{
    id: IDS.card,
    attrs: { tags: '摘录,待整理', 'custom-type': '想法', 'custom-source-type': '网页', 'custom-next-review': '2026-12-31' },
  }])
  assert.deepEqual(env.fake.attrs.get(IDS.card), {
    tags: '摘录,待整理', 'custom-type': '想法', 'custom-source-type': '网页', 'custom-next-review': '2026-12-31',
  })
  const entry = env.journal.latest()
  assert.equal(entry.type, 'create')
  assert.equal(entry.id, 'op-test-1')
  assert.equal(entry.card.id, IDS.card)
  assert.equal(entry.parent.id, IDS.parent)
  assert.equal(entry.snapshot.complete, true)
  assert.equal(entry.snapshot.children.length, 1)
  assert.equal(Object.hasOwn(entry, 'apiToken'), false)
})

test('save_card rejects illegal or reserved metadata and source values before any SiYuan call', async (t) => {
  const env = setupFeatureEnv(t)
  const cases = [
    [{ tags: ['未知标签'] }, 'invalid_tag'],
    [{ tags: ['摘录', '想法', '问题', '行动', '收件箱', '已沉淀'] }, 'invalid_tags'],
    [{ properties: { unknown: 'x' } }, 'invalid_property'],
    [{ properties: { 类型: '未知' } }, 'invalid_property_value'],
    [{ properties: { 'recorded-date': '2026-02-30' } }, 'invalid_property_value'],
    [{ properties: { title: '覆盖标题' } }, 'invalid_property'],
    [{ source: { type: '网页', url: 'javascript:alert(1)' } }, 'invalid_source'],
    [{ source: { type: '网页', recorded_at: '2020-01-01' } }, 'invalid_source'],
    [{ source: { type: '不存在' } }, 'invalid_source'],
  ]
  for (const [extra, code] of cases) {
    await captureError(env.notes.createCard({ title: '不能写', markdown: '正文', ...extra }), code)
  }
  assert.equal(env.fake.calls.lsNotebooks.length, 0)
  assert.equal(env.fake.calls.querySql.length, 0)
  assert.equal(env.fake.calls.createDocByParent.length, 0)
  assert.equal(env.fake.calls.setBlockAttrs.length, 0)
  assert.equal(env.fake.calls.getBlockAttrs.length, 0)
  assert.equal(env.journal.latest(), null)
})

test('save_card appends a structured source section, generates recorded time, and auto-fills source properties', async (t) => {
  const env = setupFeatureEnv(t)
  const markdown = '## 核心\n\n保留尾随空格  \n'
  const result = await env.notes.createCard({
    title: '来源卡片',
    markdown,
    tags: ['摘录'],
    source: {
      type: '网页', title: '示例文章', url: 'https://example.com/a?x=1', excerpt: '第一行原文\n\n第二行原文',
      location: '第 3 节', session_id: 'sess_ABC-123',
    },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.tags, ['摘录'])
  assert.deepEqual(result.properties, { 'source-type': '网页', 'recorded-date': '2026-12-28' })
  const body = env.fake.calls.createDocByParent[0].markdown
  assert.ok(body.startsWith(`${markdown}\n## 来源\n`))
  assert.match(body, /- 来源类型：网页/)
  assert.match(body, /- 标题：示例文章/)
  assert.match(body, /- 链接：<https:\/\/example\.com\/a\?x=1>/)
  assert.match(body, /- 位置：第 3 节/)
  assert.ok(body.includes(`- 记录时间：${formatLocalDateTime(FIXED_NOW)}`))
  assert.match(body, /- DSH 会话 ID：sess_ABC-123/)
  assert.ok(body.endsWith('**原文摘录**\n\n> 第一行原文\n>\n> 第二行原文'))
  assert.equal(body.includes('2020-01-01'), false)
  assert.equal(body.includes('siyuan://blocks'), false)
  assert.deepEqual(env.fake.attrs.get(IDS.card), {
    tags: '摘录', 'custom-source-type': '网页', 'custom-recorded-date': '2026-12-28',
  })
})

test('save_card without source/features keeps legacy body, result shape, and does not create an empty source section', async (t) => {
  const env = setupFeatureEnv(t)
  const markdown = '  保留首尾空白  \n\n- 一\n- 二\n'
  const result = await env.notes.createCard({ title: '旧行为', markdown })
  const { operation_id: operationId, ...legacyResult } = result
  assert.equal(operationId, 'op-test-1')
  assert.deepEqual(legacyResult, {
    ok: true,
    created: true,
    card: { id: IDS.card, title: '旧行为', hpath: '/收集箱/旧行为', notebook: '知识库', notebook_id: 'nb-open', uri: `siyuan://blocks/${IDS.card}` },
    parent: { id: IDS.parent, title: '收集箱', hpath: '/收集箱', notebook: '知识库', notebook_id: 'nb-open' },
    destination_source: 'default',
  })
  assert.equal(env.fake.calls.createDocByParent[0].markdown, markdown)
  assert.equal(env.fake.calls.createDocByParent[0].markdown.includes('## 来源'), false)
})

test('title templates render local date/time/source/type for duplicate checks, payload and result', async (t) => {
  const env = setupFeatureEnv(t, { config: { titleTemplate: '{date} {time}｜{type}｜{source}｜{title}' } })
  const args = {
    title: '  原题  ',
    markdown: '正文',
    properties: { 类型: '行动' },
    source: { type: '网页', title: '文章标题' },
  }
  const first = await env.notes.createCard(args)
  assert.equal(first.ok, true)
  const expected = '2026-12-28 09:05｜行动｜文章标题｜原题'
  assert.equal(first.card.title, expected)
  assert.equal(env.fake.calls.createDocByParent[0].title.text, expected)
  assert.equal(env.fake.calls.createDocByParent[0].nameConditions[0].title, expected)
  assert.equal(env.fake.childrenOf('nb-open', '/20260101000000-parent1.sy')[0].name, expected)

  await captureError(env.notes.createCard({ ...args, title: '原题' }), 'duplicate_title')
  assert.equal(env.fake.calls.createDocByParent.length, 1)

  env.clock.now = new Date(2027, 0, 2, 3, 4, 5)
  const second = await env.notes.createCard({ ...args, title: '原题', destination: IDS.parent })
  assert.equal(second.ok, true)
  assert.equal(second.card.title, '2027-01-02 03:04｜行动｜文章标题｜原题')
})

test('template errors and final-title validation happen before any destination or creation call', async (t) => {
  {
    const env = setupFeatureEnv(t, { config: { titleTemplate: '{title}-{bogus}' } })
    await captureError(env.notes.createCard({ title: '标题', markdown: '正文' }), 'invalid_title_template')
    assert.equal(env.fake.calls.lsNotebooks.length, 0)
    assert.equal(env.fake.calls.createDocByParent.length, 0)
  }
  {
    const env = setupFeatureEnv(t, { config: { titleTemplate: '{title}' } })
    for (const title of ['   ', 'a'.repeat(513), 'bad\nline']) {
      await captureError(env.notes.createCard({ title, markdown: '正文' }), 'invalid_title')
    }
    assert.equal(env.fake.calls.lsNotebooks.length, 0)
    assert.equal(env.fake.calls.createDocByParent.length, 0)
  }
  {
    const env = setupFeatureEnv(t, { config: { titleTemplate: '{type}' } })
    await captureError(env.notes.createCard({ title: '正文标题', markdown: '正文' }), 'invalid_title')
    assert.equal(env.fake.calls.createDocByParent.length, 0)
  }
})

test('save_excerpt builds quote → understanding → source and applies A7/A8/A9 defaults', async (t) => {
  const env = setupFeatureEnv(t)
  const excerpt = '读书足以怡情，\n足以傅彩。'
  const result = await env.notes.createExcerpt({
    title: '论读书',
    excerpt,
    annotation: '我的理解：先读完，再带着问题重读。',
    source: {
      type: '书籍', title: '培根随笔', location: '第 1 篇', excerpt: '另附的原文依据',
    },
    tags: ['摘录', '想法'],
  })
  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.deepEqual(result.tags, ['摘录', '想法'])
  assert.deepEqual(result.properties, { type: '摘录', 'source-type': '书籍', 'recorded-date': '2026-12-28' })
  const body = env.fake.calls.createDocByParent[0].markdown
  assert.ok(body.startsWith(`> 读书足以怡情，\n> 足以傅彩。\n\n## 我的理解/批注\n\n我的理解：先读完，再带着问题重读。\n\n## 来源\n`))
  assert.ok(body.endsWith('**原文摘录**\n\n> 另附的原文依据'))
  assert.equal(body.includes('## 我的理解/批注'), true)
  assert.equal(body.split('我的理解：先读完，再带着问题重读。').length - 1, 1)
  assert.equal(env.fake.calls.createDocByParent[0].id, IDS.card)
  assert.equal(env.journal.latest().type, 'create')
})

test('save_excerpt omits the annotation and source sections when absent but still defaults type to 摘录', async (t) => {
  const env = setupFeatureEnv(t)
  const result = await env.notes.createExcerpt({ title: '只有原文', excerpt: '逐字保留的原文' })
  assert.equal(result.ok, true)
  assert.equal(env.fake.calls.createDocByParent[0].markdown, '> 逐字保留的原文')
  assert.deepEqual(result.tags, [])
  assert.deepEqual(result.properties, { type: '摘录' })
  assert.equal(env.fake.calls.createDocByParent[0].markdown.includes('## 我的理解/批注'), false)
  assert.equal(env.fake.calls.createDocByParent[0].markdown.includes('## 来源'), false)
})

test('save_excerpt rejects blank/oversized excerpts and invalid annotations before any write', async (t) => {
  const env = setupFeatureEnv(t)
  for (const [args, code] of [
    [{ title: '空', excerpt: '' }, 'empty_excerpt'],
    [{ title: '空', excerpt: '   ' }, 'empty_excerpt'],
    [{ title: '空', excerpt: undefined }, 'empty_excerpt'],
    [{ title: '长', excerpt: 'x'.repeat(10001) }, 'excerpt_too_long'],
    [{ title: '批注', excerpt: '原文', annotation: 42 }, 'invalid_annotation'],
    [{ title: '批注', excerpt: '原文', annotation: 'x'.repeat(20001) }, 'invalid_annotation'],
  ]) {
    await captureError(env.notes.createExcerpt(args), code)
  }
  assert.equal(env.fake.calls.lsNotebooks.length, 0)
  assert.equal(env.fake.calls.createDocByParent.length, 0)
})

test('save_excerpt reuses default/explicit destination, title template, and rejects same final title', async (t) => {
  const env = setupFeatureEnv(t, { config: { titleTemplate: '{type}｜{title}' } })
  const first = await env.notes.createExcerpt({ title: '同题', excerpt: '原文一', destination: IDS.parent })
  assert.equal(first.card.title, '摘录｜同题')
  await captureError(env.notes.createExcerpt({ title: '同题', excerpt: '原文二' }), 'duplicate_title')
  assert.equal(env.fake.calls.createDocByParent.length, 1)
})

test('metadata write failure returns ok:false partial:true and reports actually applied values, while keeping an undo entry', async (t) => {
  const env = setupFeatureEnv(t)
  env.fake.fail.setBlockAttrs = new SiYuanError('思源返回错误：拒绝写入属性（encrypted）', {
    code: 'api_error', endpoint: '/api/attr/setBlockAttrs', apiCode: -1, data: { reason: 'encrypted' },
  })
  const result = await env.notes.createCard({
    title: '部分成功', markdown: '正文', tags: ['摘录'], properties: { 状态: '收件箱' },
  })
  assert.equal(result.ok, false)
  assert.equal(result.created, true)
  assert.equal(result.partial, true)
  assert.equal(result.card.id, IDS.card)
  assert.equal(result.operation_id, 'op-test-1')
  assert.deepEqual(result.requested, { tags: ['摘录'], properties: { status: '收件箱' } })
  assert.deepEqual(result.applied, { tags: [], properties: {} })
  assert.equal(result.error.code, 'metadata_write_failed')
  assert.equal(result.error.reason, 'encrypted')
  assert.equal(Object.hasOwn(result, 'tags'), false)
  assert.equal(env.fake.calls.createDocByParent.length, 1)
  assert.equal(env.fake.calls.setBlockAttrs.length, 1)
  assert.equal(env.fake.calls.getBlockAttrs.length, 1)
  const entry = env.journal.latest()
  assert.equal(entry.type, 'create')
  assert.equal(entry.snapshot.complete, true)
  assert.deepEqual(entry.snapshot.attrs, {})
})

test('metadata read-back mismatch is a partial failure and returns only what was actually observed', async (t) => {
  const env = setupFeatureEnv(t)
  const original = env.fake.setBlockAttrs.bind(env.fake)
  env.fake.setBlockAttrs = async (id, attrs, signal) => original(id, { tags: '摘录' }, signal)
  const result = await env.notes.createCard({
    title: '只写入了标签', markdown: '正文', tags: ['摘录'], properties: { 状态: '收件箱' },
  })
  assert.equal(result.ok, false)
  assert.equal(result.created, true)
  assert.equal(result.partial, true)
  assert.equal(result.error.code, 'metadata_verify_failed')
  assert.deepEqual(result.applied, { tags: ['摘录'], properties: {} })
  assert.deepEqual(result.requested.properties, { status: '收件箱' })
})

test('a journal failure after creation is reported as partial, never as complete success', async (t) => {
  const env = setupFeatureEnv(t)
  env.notes.journal = { append() { throw new NotesError('journal_unavailable', '磁盘满，无法记录') } }
  const result = await env.notes.createCard({ title: '未记日志', markdown: '正文' })
  assert.equal(result.ok, false)
  assert.equal(result.created, true)
  assert.equal(result.partial, true)
  assert.equal(result.card.id, IDS.card)
  assert.equal(result.error.code, 'journal_unavailable')
  assert.equal(Object.hasOwn(result, 'operation_id'), false)
  assert.equal(env.fake.calls.createDocByParent.length, 1)
})

test('explicit empty metadata and excerpts with a vocabulary lacking the default type return empty applied maps', async (t) => {
  {
    const env = setupFeatureEnv(t)
    const result = await env.notes.createCard({ title: '空元数据', markdown: '正文', tags: [], properties: {} })
    assert.equal(result.ok, true)
    assert.deepEqual(result.tags, [])
    assert.deepEqual(result.properties, {})
    assert.equal(env.fake.calls.setBlockAttrs.length, 0)
  }
  {
    const env = setupFeatureEnv(t, {
      config: {
        vocabulary: {
          tags: ['摘录'],
          properties: [{ key: 'status', label: '状态', options: ['收件箱'] }],
        },
      },
    })
    const result = await env.notes.createExcerpt({ title: '无默认类型', excerpt: '原文' })
    assert.equal(result.ok, true)
    assert.deepEqual(result.tags, [])
    assert.deepEqual(result.properties, {})
    assert.equal(env.fake.calls.setBlockAttrs.length, 0)
  }
})
