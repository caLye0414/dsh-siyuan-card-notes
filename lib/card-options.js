/**
 * Card authoring policy: title templates, the configurable tag/property
 * vocabulary, and source-evidence / excerpt formatting.
 *
 * Everything here is pure so the Host tools can validate the complete write
 * before any SiYuan request is made.
 */
import { NotesError } from './notes-error.js'

export const DEFAULT_TITLE_TEMPLATE = '{title}'
export const TITLE_PLACEHOLDERS = Object.freeze(['title', 'date', 'time', 'source', 'type'])
export const MAX_TAGS = 5
export const MAX_PROPERTIES = 8
export const MAX_TAG_CODE_POINTS = 32
export const MAX_PROPERTY_VALUE_CODE_POINTS = 120
export const MAX_TITLE_TEMPLATE_CODE_POINTS = 200
export const MAX_HEADING_CODE_POINTS = 120
export const MAX_ANNOTATION_CODE_POINTS = 20000
export const MAX_EXCERPT_CODE_POINTS = 10000
export const MAX_SOURCE_TITLE_CODE_POINTS = 300
export const MAX_SOURCE_URL_CODE_POINTS = 2048
export const MAX_SOURCE_LOCATION_CODE_POINTS = 200
export const MAX_SESSION_ID_CODE_POINTS = 128

const SOURCE_TYPES = Object.freeze([
  { type: 'conversation', label: '对话', aliases: ['对话', 'conversation', 'chat'] },
  { type: 'web', label: '网页', aliases: ['网页', 'web', 'url'] },
  { type: 'book', label: '书籍', aliases: ['书籍', 'book'] },
  { type: 'file', label: '文件', aliases: ['文件', 'file'] },
  { type: 'other', label: '其他', aliases: ['其他', 'other'] },
])

const DEFAULT_VOCABULARY_SOURCE = {
  tags: ['摘录', '想法', '问题', '行动', '收件箱', '待整理', '已沉淀'],
  properties: [
    { key: 'type', label: '类型', options: ['摘录', '想法', '问题', '行动'] },
    { key: 'status', label: '状态', options: ['收件箱', '待整理', '已沉淀'] },
    { key: 'source-type', label: '来源类型', options: ['对话', '网页', '书籍', '文件', '其他'] },
    { key: 'recorded-date', label: '记录日期', format: 'date' },
    { key: 'next-review', label: '下次回顾', format: 'date' },
  ],
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

export const DEFAULT_VOCABULARY = deepFreeze(structuredClone(DEFAULT_VOCABULARY_SOURCE))

export function cloneVocabulary(value = DEFAULT_VOCABULARY) {
  return structuredClone(value)
}

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function codePointLength(value) {
  return [...String(value)].length
}

export function containsControlCharacter(value) {
  return /[\u0000-\u001f\u007f]/.test(String(value))
}

/* --------------------------------- titles --------------------------------- */

/** Validate and trim a title template; unknown or malformed placeholders fail. */
export function normalizeTitleTemplate(value) {
  if (typeof value !== 'string') {
    throw new NotesError('invalid_title_template', '卡片标题模板必须是文本。')
  }
  const template = value.trim()
  if (!template) throw new NotesError('invalid_title_template', '卡片标题模板不能为空；默认模板为 {title}。')
  if (codePointLength(template) > MAX_TITLE_TEMPLATE_CODE_POINTS) {
    throw new NotesError('invalid_title_template', `卡片标题模板不能超过 ${MAX_TITLE_TEMPLATE_CODE_POINTS} 个字符。`)
  }
  const allowed = new Set(TITLE_PLACEHOLDERS)
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    if (!allowed.has(match[1])) {
      throw new NotesError(
        'invalid_title_template',
        `卡片标题模板包含未知占位符 {${match[1]}}。可用占位符：${TITLE_PLACEHOLDERS.map((name) => `{${name}}`).join('、')}。`,
      )
    }
  }
  const leftover = template.replace(/\{(?:title|date|time|source|type)\}/g, '')
  if (/[{}]/.test(leftover)) {
    throw new NotesError(
      'invalid_title_template',
      `卡片标题模板的花括号格式不正确。可用占位符：${TITLE_PLACEHOLDERS.map((name) => `{${name}}`).join('、')}。`,
    )
  }
  return template
}

const pad2 = (value) => String(value).padStart(2, '0')

export function formatLocalDate(date) {
  const value = date instanceof Date ? date : new Date(date)
  return `${String(value.getFullYear()).padStart(4, '0')}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`
}

export function formatLocalTime(date) {
  const value = date instanceof Date ? date : new Date(date)
  return `${pad2(value.getHours())}:${pad2(value.getMinutes())}`
}

export function formatLocalDateTime(date) {
  const value = date instanceof Date ? date : new Date(date)
  const offsetMinutes = -value.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absolute = Math.abs(offsetMinutes)
  return `${formatLocalDate(value)} ${pad2(value.getHours())}:${pad2(value.getMinutes())}:${pad2(value.getSeconds())} ${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`
}

/** Render and validate the final card title. It is used for duplicate checks. */
export function renderCardTitle(template, values = {}) {
  const normalized = normalizeTitleTemplate(template ?? DEFAULT_TITLE_TEMPLATE)
  const now = values.now instanceof Date ? values.now : new Date()
  const replacements = {
    title: typeof values.title === 'string' ? values.title.trim() : '',
    date: formatLocalDate(now),
    time: formatLocalTime(now),
    source: typeof values.source === 'string' ? values.source.trim() : '',
    type: typeof values.type === 'string' ? values.type.trim() : '',
  }
  const rendered = normalized.replace(/\{([^{}]*)\}/g, (_match, name) => replacements[name] ?? '')
  const title = rendered.trim()
  if (!title) {
    throw new NotesError('invalid_title', '渲染后的卡片标题为空，请检查标题和标题模板。')
  }
  if (codePointLength(title) > 512) {
    throw new NotesError('invalid_title', '渲染后的卡片标题不能超过 512 个字符。')
  }
  if (containsControlCharacter(title)) {
    throw new NotesError('invalid_title', '渲染后的卡片标题不能包含换行或其他控制字符。')
  }
  if (title === '.' || title === '..') throw new NotesError('invalid_title', '卡片标题不能是 . 或 ..。')
  return title
}

/* ------------------------------- vocabulary ------------------------------- */

function normalizeTagList(value) {
  if (!Array.isArray(value)) {
    throw new NotesError('invalid_vocabulary', '词表 tags 必须是字符串数组。')
  }
  if (value.length > 50) throw new NotesError('invalid_vocabulary', '词表 tags 最多配置 50 个标签。')
  const seen = new Set()
  const tags = []
  for (const item of value) {
    if (typeof item !== 'string') throw new NotesError('invalid_vocabulary', '词表 tags 中的每一项都必须是字符串。')
    if (containsControlCharacter(item) || item.includes(',')) {
      throw new NotesError('invalid_vocabulary', `标签「${item.trim()}」不能包含逗号、换行或其他控制字符。`)
    }
    const tag = item.trim()
    if (!tag) throw new NotesError('invalid_vocabulary', '词表 tags 中不能包含空标签。')
    if (codePointLength(tag) > MAX_TAG_CODE_POINTS) {
      throw new NotesError('invalid_vocabulary', `标签「${tag}」超过 ${MAX_TAG_CODE_POINTS} 个字符。`)
    }
    if (seen.has(tag)) throw new NotesError('invalid_vocabulary', `词表 tags 中标签「${tag}」重复。`)
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

function normalizePropertyList(value) {
  if (!Array.isArray(value)) {
    throw new NotesError('invalid_vocabulary', '词表 properties 必须是字段定义数组。')
  }
  if (value.length > 20) throw new NotesError('invalid_vocabulary', '词表 properties 最多配置 20 个字段。')
  const seenKeys = new Set()
  const seenLabels = new Set()
  const properties = []
  for (const item of value) {
    if (!isPlainObject(item)) throw new NotesError('invalid_vocabulary', '词表 properties 中的每一项都必须是对象。')
    const allowedKeys = new Set(['key', 'label', 'options', 'format'])
    for (const key of Object.keys(item)) {
      if (!allowedKeys.has(key)) throw new NotesError('invalid_vocabulary', `属性定义包含未知字段「${key}」。`)
    }
    if (typeof item.key !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(item.key) || item.key.startsWith('sy-')) {
      throw new NotesError(
        'invalid_vocabulary',
        '属性 key 必须以小写字母开头，只含小写字母、数字和连字符，最长 24 个字符，且不能以 sy- 开头。',
      )
    }
    if (typeof item.label !== 'string' || !item.label.trim() || containsControlCharacter(item.label)) {
      throw new NotesError('invalid_vocabulary', `属性「${item.key}」需要非空且不含控制字符的 label。`)
    }
    const label = item.label.trim()
    if (codePointLength(label) > MAX_TAG_CODE_POINTS) {
      throw new NotesError('invalid_vocabulary', `属性「${item.key}」的 label 不能超过 ${MAX_TAG_CODE_POINTS} 个字符。`)
    }
    if (seenKeys.has(item.key)) throw new NotesError('invalid_vocabulary', `词表 properties 中 key「${item.key}」重复。`)
    if (seenLabels.has(label)) throw new NotesError('invalid_vocabulary', `词表 properties 中 label「${label}」重复。`)
    const hasOptions = Object.hasOwn(item, 'options')
    const hasFormat = Object.hasOwn(item, 'format')
    if (hasOptions === hasFormat) {
      throw new NotesError('invalid_vocabulary', `属性「${label}」必须且只能定义 options 或 format。`)
    }
    let normalized
    if (hasOptions) {
      if (!Array.isArray(item.options) || item.options.length === 0 || item.options.length > 50) {
        throw new NotesError('invalid_vocabulary', `属性「${label}」的 options 必须是 1–50 个值的非空数组。`)
      }
      const options = []
      const seenOptions = new Set()
      for (const option of item.options) {
        if (typeof option !== 'string') throw new NotesError('invalid_vocabulary', `属性「${label}」的选项必须是字符串。`)
        const text = option.trim()
        if (!text || containsControlCharacter(text) || codePointLength(text) > MAX_PROPERTY_VALUE_CODE_POINTS) {
          throw new NotesError('invalid_vocabulary', `属性「${label}」的选项必须非空、不含控制字符且不超过 ${MAX_PROPERTY_VALUE_CODE_POINTS} 个字符。`)
        }
        if (seenOptions.has(text)) throw new NotesError('invalid_vocabulary', `属性「${label}」的选项「${text}」重复。`)
        seenOptions.add(text)
        options.push(text)
      }
      normalized = { key: item.key, label, options }
    } else {
      if (item.format !== 'date') {
        throw new NotesError('invalid_vocabulary', `属性「${label}」的 format 目前只支持 "date"。`)
      }
      normalized = { key: item.key, label, format: 'date' }
    }
    seenKeys.add(item.key)
    seenLabels.add(label)
    properties.push(normalized)
  }
  return properties
}

/** Validate configurable tags and property fields, filling omitted groups from defaults. */
export function normalizeVocabulary(value) {
  if (value === undefined) return cloneVocabulary()
  if (!isPlainObject(value)) throw new NotesError('invalid_vocabulary', '词表 vocabulary 必须是包含 tags 和 properties 的对象。')
  const allowed = new Set(['tags', 'properties'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new NotesError('invalid_vocabulary', `词表 vocabulary 包含未知字段「${key}」。`)
  }
  return {
    tags: normalizeTagList(Object.hasOwn(value, 'tags') ? value.tags : DEFAULT_VOCABULARY_SOURCE.tags),
    properties: normalizePropertyList(
      Object.hasOwn(value, 'properties') ? value.properties : DEFAULT_VOCABULARY_SOURCE.properties,
    ),
  }
}

function isValidLocalDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(0)
  probe.setUTCHours(0, 0, 0, 0)
  probe.setUTCFullYear(year, month - 1, day)
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

function findPropertyDefinition(vocabulary, inputKey) {
  return vocabulary.properties.find((property) => property.key === inputKey || property.label === inputKey)
}

/**
 * Validate explicit tags/properties against the configured vocabulary and fill
 * deterministic metadata derived from a source or from an excerpt card.
 */
export function resolveMetadata(args, vocabularyInput, options = {}) {
  let vocabulary
  try {
    vocabulary = normalizeVocabulary(vocabularyInput ?? DEFAULT_VOCABULARY)
  } catch (error) {
    if (error instanceof NotesError) throw new NotesError('invalid_vocabulary', `插件配置的词表无效：${error.message}`)
    throw error
  }
  const now = options.now instanceof Date ? options.now : new Date()

  let tags = []
  if (args.tags !== undefined) {
    if (!Array.isArray(args.tags)) throw new NotesError('invalid_tags', 'tags 必须是字符串数组。')
    if (args.tags.length > MAX_TAGS) throw new NotesError('invalid_tags', `一张卡片最多设置 ${MAX_TAGS} 个标签。`)
    const seen = new Set()
    for (const item of args.tags) {
      if (typeof item !== 'string') throw new NotesError('invalid_tags', '每个标签都必须是字符串。')
      const tag = item.trim()
      if (!tag) throw new NotesError('invalid_tags', '标签不能为空。')
      if (codePointLength(tag) > MAX_TAG_CODE_POINTS) {
        throw new NotesError('invalid_tags', `标签「${tag}」不能超过 ${MAX_TAG_CODE_POINTS} 个字符。`)
      }
      if (!vocabulary.tags.includes(tag)) {
        throw new NotesError(
          'invalid_tag',
          `标签「${tag}」不在已配置的词表中。可用标签：${vocabulary.tags.length > 0 ? vocabulary.tags.join('、') : '（未配置）'}。`,
        )
      }
      if (!seen.has(tag)) {
        seen.add(tag)
        tags.push(tag)
      }
    }
  }

  const requested = new Map()
  if (args.properties !== undefined) {
    if (!isPlainObject(args.properties)) throw new NotesError('invalid_properties', 'properties 必须是以字段名为键的对象。')
    const entries = Object.entries(args.properties)
    if (entries.length > MAX_PROPERTIES) {
      throw new NotesError('invalid_properties', `一张卡片最多设置 ${MAX_PROPERTIES} 个属性。`)
    }
    for (const [rawKey, rawValue] of entries) {
      const key = typeof rawKey === 'string' ? rawKey.trim() : rawKey
      const definition = findPropertyDefinition(vocabulary, key)
      if (!definition) {
        const names = vocabulary.properties.map((property) => `${property.label}(${property.key})`).join('、')
        throw new NotesError(
          'invalid_property',
          `属性「${key}」不在已配置的词表中。可用字段：${names.length > 0 ? names : '（未配置）'}。`,
        )
      }
      if (requested.has(definition.key)) {
        throw new NotesError('invalid_property', `属性「${definition.label}」被重复指定。`)
      }
      if (typeof rawValue !== 'string') {
        throw new NotesError('invalid_property_value', `属性「${definition.label}」的值必须是字符串。`)
      }
      const value = rawValue.trim()
      if (!value) throw new NotesError('invalid_property_value', `属性「${definition.label}」的值不能为空。`)
      if (codePointLength(value) > MAX_PROPERTY_VALUE_CODE_POINTS) {
        throw new NotesError('invalid_property_value', `属性「${definition.label}」的值不能超过 ${MAX_PROPERTY_VALUE_CODE_POINTS} 个字符。`)
      }
      if (definition.options) {
        if (!definition.options.includes(value)) {
          throw new NotesError(
            'invalid_property_value',
            `属性「${definition.label}」的值「${value}」不在允许的选项内。可选值：${definition.options.join('、')}。`,
          )
        }
      } else if (!isValidLocalDate(value)) {
        throw new NotesError('invalid_property_value', `属性「${definition.label}」必须是有效日期，格式 YYYY-MM-DD。`)
      }
      requested.set(definition.key, value)
    }
  }

  // Deterministic defaults: excerpt cards default to type 摘录 when that value
  // exists; a source fills source-type and recorded-date while never overriding
  // an explicit caller value.
  if (options.defaultType && !requested.has('type')) {
    const typeDefinition = vocabulary.properties.find((property) => property.key === 'type')
    if (typeDefinition?.options?.includes(options.defaultType)) requested.set('type', options.defaultType)
  }
  if (options.source) {
    if (!requested.has('source-type')) {
      const sourceTypeDefinition = vocabulary.properties.find((property) => property.key === 'source-type')
      if (sourceTypeDefinition?.options?.includes(options.source.label)) {
        requested.set('source-type', options.source.label)
      }
    }
    if (!requested.has('recorded-date')) {
      const dateDefinition = vocabulary.properties.find((property) => property.key === 'recorded-date')
      if (dateDefinition?.format === 'date') requested.set('recorded-date', formatLocalDate(now))
    }
  }

  const properties = {}
  for (const definition of vocabulary.properties) {
    if (requested.has(definition.key)) properties[definition.key] = requested.get(definition.key)
  }
  return { tags, properties, vocabulary }
}

/** Convert validated card metadata into the only SiYuan attributes we write. */
export function metadataToSiYuanAttrs(metadata) {
  const attrs = {}
  if (metadata.tags.length > 0) attrs.tags = metadata.tags.join(',')
  for (const [key, value] of Object.entries(metadata.properties)) attrs[`custom-${key}`] = value
  return attrs
}

export function parseSiYuanTags(value) {
  if (typeof value !== 'string' || !value.trim()) return []
  const tags = []
  for (const part of value.split(',')) {
    const tag = part.trim()
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

/** Interpret what SiYuan actually stored, for honest "applied" results. */
export function readAppliedMetadata(attrs, metadata) {
  const actual = isPlainObject(attrs) ? attrs : {}
  const tags = parseSiYuanTags(actual.tags)
  const properties = {}
  for (const key of Object.keys(metadata.properties)) {
    const value = actual[`custom-${key}`]
    if (typeof value === 'string' && value !== '') properties[key] = value
  }
  return { tags, properties }
}

export function matchesRequestedMetadata(applied, metadata) {
  if (applied.tags.length !== metadata.tags.length) return false
  if (metadata.tags.some((tag) => !applied.tags.includes(tag))) return false
  for (const [key, value] of Object.entries(metadata.properties)) {
    if (applied.properties[key] !== value) return false
  }
  return Object.keys(applied.properties).length === Object.keys(metadata.properties).length
}

/* --------------------------------- source --------------------------------- */

function readOptionalText(value, label, maxCodePoints, code) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new NotesError(code, `${label}必须是文本。`)
  const text = value.trim()
  if (!text) return undefined
  if (codePointLength(text) > maxCodePoints) throw new NotesError(code, `${label}不能超过 ${maxCodePoints} 个字符。`)
  if (containsControlCharacter(text)) throw new NotesError(code, `${label}不能包含换行或其他控制字符。`)
  return text
}

/** Validate optional structured provenance. recorded_at is always generated. */
export function normalizeSource(value, now = new Date()) {
  if (value === undefined || value === null) return null
  if (!isPlainObject(value)) throw new NotesError('invalid_source', '来源信息 source 必须是对象。')
  const allowed = new Set(['type', 'title', 'url', 'excerpt', 'location', 'session_id'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new NotesError('invalid_source', `来源信息包含未知字段「${key}」。记录时间由插件自动生成。`)
  }
  if (typeof value.type !== 'string' || !value.type.trim()) {
    throw new NotesError('invalid_source', '来源信息必须包含 type：对话、网页、书籍、文件或其他。')
  }
  const rawType = value.type.trim().toLocaleLowerCase()
  const typeInfo = SOURCE_TYPES.find((item) => item.aliases.some((alias) => alias.toLocaleLowerCase() === rawType))
  if (!typeInfo) {
    throw new NotesError('invalid_source', `来源类型「${value.type}」无效；只支持：对话、网页、书籍、文件、其他。`)
  }
  const title = readOptionalText(value.title, '来源标题', MAX_SOURCE_TITLE_CODE_POINTS, 'invalid_source')
  const location = readOptionalText(value.location, '来源位置', MAX_SOURCE_LOCATION_CODE_POINTS, 'invalid_source')

  let url
  if (value.url !== undefined && value.url !== null) {
    if (typeof value.url !== 'string') throw new NotesError('invalid_source', '来源 URL 必须是文本。')
    const rawUrl = value.url.trim()
    if (rawUrl) {
      if (codePointLength(rawUrl) > MAX_SOURCE_URL_CODE_POINTS) {
        throw new NotesError('invalid_source', `来源 URL 不能超过 ${MAX_SOURCE_URL_CODE_POINTS} 个字符。`)
      }
      let parsed
      try {
        parsed = new URL(rawUrl)
      } catch {
        throw new NotesError('invalid_source', '来源 URL 不是有效的 URL。')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new NotesError('invalid_source', '来源 URL 只支持 http:// 或 https://。')
      }
      url = parsed.toString()
    }
  }

  let excerpt
  if (value.excerpt !== undefined && value.excerpt !== null) {
    if (typeof value.excerpt !== 'string') throw new NotesError('invalid_source', '来源原文摘录必须是文本。')
    if (!value.excerpt.trim()) {
      if (value.excerpt.length > 0) throw new NotesError('invalid_source', '来源原文摘录不能只有空白。')
    } else {
      if (codePointLength(value.excerpt) > MAX_EXCERPT_CODE_POINTS) {
        throw new NotesError('invalid_source', `来源原文摘录不能超过 ${MAX_EXCERPT_CODE_POINTS} 个字符。`)
      }
      excerpt = value.excerpt
    }
  }

  let sessionId
  if (value.session_id !== undefined && value.session_id !== null) {
    const rawSession = value.session_id
    if (typeof rawSession !== 'string') throw new NotesError('invalid_source', 'DSH 会话 ID 必须是文本。')
    const trimmed = rawSession.trim()
    if (trimmed) {
      if (codePointLength(trimmed) > MAX_SESSION_ID_CODE_POINTS) {
        throw new NotesError('invalid_source', `DSH 会话 ID 不能超过 ${MAX_SESSION_ID_CODE_POINTS} 个字符。`)
      }
      if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
        throw new NotesError('invalid_source', 'DSH 会话 ID 只能包含字母、数字、点、下划线、冒号和连字符。')
      }
      sessionId = trimmed
    }
  }

  return {
    type: typeInfo.type,
    label: typeInfo.label,
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    ...(excerpt !== undefined ? { excerpt } : {}),
    ...(location ? { location } : {}),
    ...(sessionId ? { sessionId } : {}),
    recordedAt: formatLocalDateTime(now),
  }
}

/** Prefix every line, preserving the source text verbatim. */
export function toBlockquote(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n')
  return normalized.split('\n').map((line) => (line.length > 0 ? `> ${line}` : '>')).join('\n')
}

export function renderSourceSection(source) {
  const lines = ['## 来源', '', `- 来源类型：${source.label}`]
  if (source.title) lines.push(`- 标题：${source.title}`)
  if (source.url) lines.push(`- 链接：<${source.url}>`)
  if (source.location) lines.push(`- 位置：${source.location}`)
  lines.push(`- 记录时间：${source.recordedAt}`)
  if (source.sessionId) lines.push(`- DSH 会话 ID：${source.sessionId}`)
  if (source.excerpt !== undefined) {
    lines.push('', '**原文摘录**', '', toBlockquote(source.excerpt))
  }
  return lines.join('\n')
}

/** Append a rendered section while leaving the original body byte-for-byte intact. */
export function appendMarkdownSection(markdown, section) {
  if (!section) return markdown
  let separator = '\n\n'
  if (markdown.endsWith('\n\n')) separator = ''
  else if (markdown.endsWith('\n')) separator = '\n'
  return `${markdown}${separator}${section}`
}

export function normalizeAnnotation(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new NotesError('invalid_annotation', '批注必须是文本。')
  if (!value.trim()) return undefined
  if (codePointLength(value) > MAX_ANNOTATION_CODE_POINTS) {
    throw new NotesError('invalid_annotation', `批注不能超过 ${MAX_ANNOTATION_CODE_POINTS} 个字符。`)
  }
  return value.trim()
}

export function normalizeExcerpt(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new NotesError('empty_excerpt', '原文摘录 excerpt 不能为空。')
  }
  if (codePointLength(value) > MAX_EXCERPT_CODE_POINTS) {
    throw new NotesError('excerpt_too_long', `原文摘录不能超过 ${MAX_EXCERPT_CODE_POINTS} 个字符。`)
  }
  return value
}

/** Build the body: original quote, clearly separated annotation, then provenance. */
export function renderExcerptMarkdown(excerpt, annotation, source) {
  let body = toBlockquote(excerpt)
  if (annotation) body += `\n\n## 我的理解/批注\n\n${annotation}`
  if (source) body += `\n\n${renderSourceSection(source)}`
  return body
}

export function normalizeAppendHeading(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new NotesError('invalid_heading', '追加小标题必须是文本。')
  const heading = value.trim()
  if (!heading) return undefined
  if (codePointLength(heading) > MAX_HEADING_CODE_POINTS) {
    throw new NotesError('invalid_heading', `追加小标题不能超过 ${MAX_HEADING_CODE_POINTS} 个字符。`)
  }
  if (containsControlCharacter(heading)) {
    throw new NotesError('invalid_heading', '追加小标题不能包含换行或其他控制字符。')
  }
  return heading
}

export function renderAppendMarkdown(markdown, heading) {
  return heading ? `### ${heading}\n\n${markdown}` : markdown
}
