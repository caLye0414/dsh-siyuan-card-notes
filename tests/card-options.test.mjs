import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_VOCABULARY,
  appendMarkdownSection,
  formatLocalDate,
  formatLocalDateTime,
  formatLocalTime,
  matchesRequestedMetadata,
  metadataToSiYuanAttrs,
  normalizeSource,
  normalizeTitleTemplate,
  normalizeVocabulary,
  readAppliedMetadata,
  renderAppendMarkdown,
  renderCardTitle,
  renderExcerptMarkdown,
  renderSourceSection,
  resolveMetadata,
} from '../lib/card-options.js'
import { NotesError } from '../lib/notes-error.js'

const NOW = new Date(2026, 11, 28, 9, 5, 7)

function hasCode(code) {
  return (error) => {
    assert.ok(error instanceof NotesError, `expected NotesError, got ${error}`)
    assert.equal(error.code, code)
    assert.equal(typeof error.message, 'string')
    return true
  }
}

test('title templates accept only the five documented placeholders and trim input', () => {
  assert.equal(normalizeTitleTemplate('  {date}-{time} · {title}  '), '{date}-{time} · {title}')
  assert.equal(normalizeTitleTemplate('{source}/{type}/{title}'), '{source}/{type}/{title}')
  for (const bad of [undefined, null, 42, {}, '', '   ']) {
    assert.throws(() => normalizeTitleTemplate(bad), hasCode('invalid_title_template'))
  }
  assert.throws(() => normalizeTitleTemplate('{title}-{unknown}'), (error) => {
    hasCode('invalid_title_template')(error)
    assert.match(error.message, /\{unknown\}/)
    return true
  })
  for (const malformed of ['{title', 'title}', '{ title }', '{title}{', '{{title}}']) {
    assert.throws(() => normalizeTitleTemplate(malformed), hasCode('invalid_title_template'), malformed)
  }
  assert.throws(() => normalizeTitleTemplate('{title}' + 'a'.repeat(200)), hasCode('invalid_title_template'))
})

test('renderCardTitle uses injected local time, source and type, and validates the final title', () => {
  const title = renderCardTitle(' {date} {time}｜{source}｜{type}｜{title} ', {
    title: '  原文标题  ', now: NOW, source: ' 某网页 ', type: '摘录',
  })
  assert.equal(title, `${formatLocalDate(NOW)} ${formatLocalTime(NOW)}｜某网页｜摘录｜原文标题`)
  assert.equal(formatLocalTime(NOW), '09:05')
  assert.match(formatLocalDateTime(NOW), /^2026-12-28 09:05:07 [+-]\d{2}:\d{2}$/)
  assert.equal(renderCardTitle('{title}', { title: '  旧行为  ', now: NOW }), '旧行为')
  assert.equal(renderCardTitle('{title}', { title: '{date}', now: NOW }), '{date}', 'placeholder-looking input is not expanded twice')
  assert.equal(renderCardTitle('{date}', { title: '', now: NOW }), '2026-12-28')
  assert.equal(renderCardTitle('{source} {title}', { title: '题名', now: NOW }), '题名')
  assert.throws(() => renderCardTitle('{title}', { title: '   ', now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{title}', { title: '😀'.repeat(513), now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{title}', { title: 'a\nb', now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{title}', { title: '.', now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{title}', { title: '..', now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{source}-{title}', { title: '题名', source: '来源\n换行', now: NOW }), hasCode('invalid_title'))
  assert.throws(() => renderCardTitle('{nope}', { title: '题名', now: NOW }), hasCode('invalid_title_template'))
})

test('default vocabulary is complete, configurable, and only maps to safe custom-* attributes', () => {
  assert.deepEqual(DEFAULT_VOCABULARY.tags, ['摘录', '想法', '问题', '行动', '收件箱', '待整理', '已沉淀'])
  assert.deepEqual(DEFAULT_VOCABULARY.properties.map((item) => [item.key, item.label]), [
    ['type', '类型'], ['status', '状态'], ['source-type', '来源类型'], ['recorded-date', '记录日期'], ['next-review', '下次回顾'],
  ])
  assert.equal(Object.isFrozen(DEFAULT_VOCABULARY), true)
  assert.equal(Object.isFrozen(DEFAULT_VOCABULARY.tags), true)
  for (const property of DEFAULT_VOCABULARY.properties) {
    assert.match(`custom-${property.key}`, /^custom-[a-z][a-z0-9-]*$/)
  }
  const custom = normalizeVocabulary({
    tags: ['读书', '待办'],
    properties: [{ key: 'rating', label: '评分', options: ['高', '中', '低'] }],
  })
  assert.deepEqual(custom, {
    tags: ['读书', '待办'],
    properties: [{ key: 'rating', label: '评分', options: ['高', '中', '低'] }],
  })
  assert.equal(normalizeVocabulary({ tags: ['仅改标签'] }).properties.length, 5)
  assert.deepEqual(normalizeVocabulary({ tags: [] }).tags, [])
  for (const bad of [
    null, [], 'x', { tags: ['ok'], extra: true }, { tags: 'x' }, { tags: ['a,b'] }, { tags: ['a', 'a'] },
    { tags: ['a\n'] }, { tags: [42] }, { tags: ['x'.repeat(33)] },
    { properties: 'x' }, { properties: [{ key: 'Bad', label: 'x', options: ['a'] }] },
    { properties: [{ key: 'source_type', label: 'x', options: ['a'] }] },
    { properties: [{ key: 'sy-hidden', label: 'x', options: ['a'] }] },
    { properties: [{ key: 'ok', label: 'x' }] },
    { properties: [{ key: 'ok', label: 'x', options: [] }] },
    { properties: [{ key: 'ok', label: 'x', options: ['a', 'a'] }] },
    { properties: [{ key: 'ok', label: 'x', format: 'text' }] },
    { properties: [{ key: 'ok', label: 'x', options: ['a'], format: 'date' }] },
    { properties: [{ key: 'ok', label: 'x', options: ['a'], extra: true }] },
    { properties: [{ key: 'ok', label: 'x', format: 'date' }, { key: 'ok2', label: 'x', format: 'date' }] },
  ]) {
    assert.throws(() => normalizeVocabulary(bad), hasCode('invalid_vocabulary'), JSON.stringify(bad))
  }
})

test('resolveMetadata accepts legal tags and properties by key or label and orders them deterministically', () => {
  const metadata = resolveMetadata({
    tags: [' 摘录 ', '行动', '摘录'],
    properties: { 类型: '想法', status: '待整理', 'next-review': '2026-12-31', 'recorded-date': '2026-02-28' },
  }, undefined, { now: NOW })
  assert.deepEqual(metadata.tags, ['摘录', '行动'])
  assert.deepEqual(metadata.properties, {
    type: '想法',
    status: '待整理',
    'recorded-date': '2026-02-28',
    'next-review': '2026-12-31',
  })
  assert.deepEqual(metadataToSiYuanAttrs(metadata), {
    tags: '摘录,行动',
    'custom-type': '想法',
    'custom-status': '待整理',
    'custom-recorded-date': '2026-02-28',
    'custom-next-review': '2026-12-31',
  })
  const attrs = {
    id: 'ignored', updated: 'ignored', tags: '行动, 摘录, 行动',
    'custom-type': '想法', 'custom-status': '待整理', 'custom-recorded-date': '2026-02-28', 'custom-next-review': '2026-12-31',
  }
  const applied = readAppliedMetadata(attrs, metadata)
  assert.deepEqual(applied.tags, ['行动', '摘录'])
  assert.deepEqual(applied.properties, metadata.properties)
  assert.equal(matchesRequestedMetadata(applied, metadata), true)
  assert.equal(matchesRequestedMetadata({ ...applied, tags: ['摘录'] }, metadata), false)
  assert.equal(matchesRequestedMetadata({ ...applied, properties: { ...applied.properties, type: '行动' } }, metadata), false)
})

test('resolveMetadata rejects unlisted values, wrong types, excess counts, invalid dates and bad limits before writing', () => {
  const cases = [
    [{ tags: '摘录' }, 'invalid_tags'],
    [{ tags: ['不存在'] }, 'invalid_tag'],
    [{ tags: ['摘录', '想法', '问题', '行动', '收件箱', '待整理'] }, 'invalid_tags'],
    [{ tags: [' '] }, 'invalid_tags'],
    [{ tags: ['x'.repeat(33)] }, 'invalid_tags'],
    [{ tags: [1] }, 'invalid_tags'],
    [{ properties: [] }, 'invalid_properties'],
    [{ properties: { unknown: 'x' } }, 'invalid_property'],
    [{ properties: { 类型: '不存在' } }, 'invalid_property_value'],
    [{ properties: { 状态: '' } }, 'invalid_property_value'],
    [{ properties: { 状态: 1 } }, 'invalid_property_value'],
    [{ properties: { 类型: '想'.repeat(121) } }, 'invalid_property_value'],
    [{ properties: { 'recorded-date': '2026-02-30' } }, 'invalid_property_value'],
    [{ properties: { 'recorded-date': '2026-2-3' } }, 'invalid_property_value'],
    [{ properties: { 'next-review': '2026-12-28T10:00' } }, 'invalid_property_value'],
    [{ properties: { 类型: '想法', type: '行动' } }, 'invalid_property'],
    [{ properties: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`f${index}`, 'x'])) }, 'invalid_properties'],
    [{ tags: ['摘录'] }, 'invalid_vocabulary', { invalid: true }],
  ]
  for (const [args, code, options] of cases) {
    assert.throws(() => resolveMetadata(args, options?.invalid ? { bad: true } : undefined, { now: NOW }), hasCode(code), JSON.stringify(args))
  }
  assert.throws(
    () => resolveMetadata({ tags: ['不存在'] }, { tags: ['读书'], properties: [] }, { now: NOW }),
    hasCode('invalid_tag'),
  )
  assert.deepEqual(resolveMetadata({ tags: ['读书'], properties: { rating: '高' } }, {
    tags: ['读书'], properties: [{ key: 'rating', label: '评分', options: ['高', '中', '低'] }],
  }, { now: NOW }).properties, { rating: '高' })
})

test('deterministic metadata fills type for excerpts and source fields without overriding explicit values', () => {
  const source = normalizeSource({ type: '网页', title: '页面' }, NOW)
  const excerptMeta = resolveMetadata({}, undefined, { now: NOW, source, defaultType: '摘录' })
  assert.deepEqual(excerptMeta.properties, { type: '摘录', 'source-type': '网页', 'recorded-date': '2026-12-28' })
  assert.deepEqual(resolveMetadata({ tags: ['想法'] }, undefined, { now: NOW, source, defaultType: '摘录' }).properties.type, '摘录')
  const explicit = resolveMetadata({
    properties: { 类型: '行动', 来源类型: '书籍', 记录日期: '2026-01-02' },
  }, undefined, { now: NOW, source, defaultType: '摘录' })
  assert.deepEqual(explicit.properties, { type: '行动', 'source-type': '书籍', 'recorded-date': '2026-01-02' })
  const custom = normalizeVocabulary({
    tags: ['摘录'],
    properties: [
      { key: 'type', label: '类型', options: ['想法'] },
      { key: 'source-type', label: '来源类型', options: ['网页'] },
    ],
  })
  assert.deepEqual(resolveMetadata({}, custom, { now: NOW, source, defaultType: '摘录' }).properties, { 'source-type': '网页' })
  assert.deepEqual(resolveMetadata({}, { tags: [], properties: [] }, { now: NOW }).properties, {})
})

test('normalizeSource validates allowed types, fields, URLs, length limits and never accepts recorded_at', () => {
  const web = normalizeSource({
    type: '网页', title: ' 标题 ', url: 'https://example.com/a?b=1#c', excerpt: '原文\n第二行', location: '第 3 节', session_id: 'sess_ABC-123',
  }, NOW)
  assert.equal(web.type, 'web')
  assert.equal(web.label, '网页')
  assert.equal(web.url, 'https://example.com/a?b=1#c')
  assert.equal(web.recordedAt, formatLocalDateTime(NOW))
  assert.equal(normalizeSource(undefined, NOW), null)
  assert.equal(normalizeSource({ type: 'conversation' }, NOW).label, '对话')
  assert.equal(normalizeSource({ type: 'book' }, NOW).label, '书籍')
  assert.equal(normalizeSource({ type: '文件' }, NOW).label, '文件')
  assert.equal(normalizeSource({ type: 'other' }, NOW).label, '其他')
  for (const bad of [
    'x', [], { type: 'unknown' }, { type: '' }, {},
    { type: '网页', recorded_at: '2020-01-01' }, { type: '网页', url: 'ftp://example.com' },
    { type: '网页', url: 'javascript:alert(1)' }, { type: '网页', url: 'file:///etc/passwd' }, { type: '网页', url: 'not a url' },
    { type: '网页', url: 42 }, { type: '网页', title: 42 }, { type: '网页', location: 'a\nb' },
    { type: '网页', title: 'x'.repeat(301) }, { type: '网页', url: `https://example.com/${'a'.repeat(2048)}` },
    { type: '网页', excerpt: 'x'.repeat(10001) }, { type: '网页', excerpt: '   ' }, { type: '网页', excerpt: 42 },
    { type: '网页', session_id: 'bad id' }, { type: '网页', session_id: 'x'.repeat(129) }, { type: '网页', session_id: 42 },
  ]) {
    assert.throws(() => normalizeSource(bad, NOW), hasCode('invalid_source'), JSON.stringify(bad))
  }
  const http = normalizeSource({ type: '网页', url: 'http://example.com' }, NOW)
  assert.equal(http.url, 'http://example.com/')
})

test('source and excerpt renderers keep evidence verbatim, separate annotation, and omit empty sections', () => {
  const source = normalizeSource({
    type: '网页', title: 'A 页面', url: 'https://example.com/x', excerpt: '第一行原文\n\n第三行 **保留**', location: '第 2 节', session_id: 's1',
  }, NOW)
  const section = renderSourceSection(source)
  assert.match(section, /^## 来源\n\n- 来源类型：网页/)
  assert.match(section, /- 标题：A 页面/)
  assert.match(section, /- 链接：<https:\/\/example\.com\/x>/)
  assert.match(section, /- 位置：第 2 节/)
  assert.match(section, new RegExp(`- 记录时间：${formatLocalDateTime(NOW).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
  assert.match(section, /- DSH 会话 ID：s1/)
  assert.ok(section.endsWith('**原文摘录**\n\n> 第一行原文\n>\n> 第三行 **保留**'))
  assert.equal(section.includes('siyuan://'), false)
  assert.equal(section.includes('dsh://'), false)

  const body = renderExcerptMarkdown('第一行原文\r\n第二行', '这是批注，不是原文。', source)
  assert.ok(body.startsWith('> 第一行原文\n> 第二行\n\n## 我的理解/批注\n\n这是批注，不是原文。\n\n## 来源\n'))
  assert.ok(body.indexOf('## 我的理解/批注') < body.indexOf('## 来源'))
  assert.ok(body.indexOf('这是批注，不是原文。') < body.indexOf('**原文摘录**'))
  assert.equal(body.split('这是批注，不是原文。').length - 1, 1)

  const plain = renderExcerptMarkdown('只有原文', undefined, undefined)
  assert.equal(plain, '> 只有原文')
  assert.equal(plain.includes('## 我的理解/批注'), false)
  assert.equal(plain.includes('## 来源'), false)
  assert.equal(renderSourceSection(normalizeSource({ type: '对话' }, NOW)).includes('DSH 会话 ID'), false)
  assert.equal(renderSourceSection(normalizeSource({ type: '对话' }, NOW)).includes('标题：'), false)
})

test('append helpers preserve the existing body and can add a dated heading', () => {
  assert.equal(appendMarkdownSection('正文', '## 来源\n\n内容'), '正文\n\n## 来源\n\n内容')
  assert.equal(appendMarkdownSection('正文\n', '结尾'), '正文\n\n结尾')
  assert.equal(appendMarkdownSection('正文\n\n', '结尾'), '正文\n\n结尾')
  assert.equal(appendMarkdownSection('正文  \n', '结尾'), '正文  \n\n结尾')
  assert.equal(appendMarkdownSection('正文', ''), '正文')
  assert.equal(renderAppendMarkdown('补充内容', '补充 2026-12-28'), '### 补充 2026-12-28\n\n补充内容')
  assert.equal(renderAppendMarkdown('补充内容', undefined), '补充内容')
})
