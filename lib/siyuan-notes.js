/**
 * Card-note behavior on top of the SiYuan kernel.
 *
 * A "card" is a child document below an existing destination document. The
 * legacy save path only creates; the A4/A6 tools can explicitly append or
 * revise one confirmed block and undo the latest plugin write.
 */
import { randomInt, randomUUID } from 'node:crypto'
import { NotesError } from './notes-error.js'
import {
  DEFAULT_TITLE_TEMPLATE,
  DEFAULT_VOCABULARY,
  appendMarkdownSection,
  normalizeAnnotation,
  normalizeAppendHeading,
  normalizeExcerpt,
  normalizeSource,
  normalizeVocabulary,
  matchesRequestedMetadata,
  metadataToSiYuanAttrs,
  readAppliedMetadata,
  renderAppendMarkdown,
  renderCardTitle,
  renderExcerptMarkdown,
  renderSourceSection,
  resolveMetadata,
} from './card-options.js'

export { NotesError } from './notes-error.js'

const DOC_ID_RE = /^\d{14}-[0-9a-zA-Z]{7}$/
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const MAX_TITLE_CODE_POINTS = 512
const MAX_MARKDOWN_CODE_POINTS = 200000
const MAX_QUERY_CODE_POINTS = 200
const PLAN_TTL_MS = 15 * 60 * 1000
const VOLATILE_ATTRS = new Set(['updated', 'scroll', 'fold', 'heading-fold'])

const sqlText = (value) => `'${String(value).replaceAll("'", "''")}'`
const escapeLike = (value) => String(value).replace(/[\\%_]/g, (character) => `\\${character}`)

/** Generate a SiYuan-style node ID: local timestamp + 7 base36 characters. */
export function generateNodeId(date = new Date(), nextRandom = () => randomInt(0, 36)) {
  const pad = (number, width = 2) => String(number).padStart(width, '0')
  const stamp = [
    pad(date.getFullYear(), 4),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('')
  let suffix = ''
  for (let index = 0; index < 7; index += 1) suffix += ID_ALPHABET[nextRandom()]
  return `${stamp}-${suffix}`
}

function readDefaultDestination(getConfig) {
  const config = getConfig() ?? {}
  return typeof config.defaultDestination === 'string' ? config.defaultDestination.trim() : ''
}

function clampLimit(value, fallback = 12, max = 30) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.min(max, Math.max(1, number))
}

function publicArea(area) {
  return {
    id: area.id,
    title: area.title,
    hpath: area.hpath,
    notebook: area.notebook,
    notebook_id: area.notebook_id,
  }
}

function publicProblem(error) {
  const problem = { code: error.code, message: error.message }
  for (const key of [
    'candidates', 'existing', 'destination', 'reason', 'operation_id', 'operation_type',
    'removed_block_ids', 'remaining_block_ids', 'block_id',
  ]) {
    if (error.details && error.details[key] !== undefined) problem[key] = error.details[key]
  }
  return problem
}

function errorResult(error) {
  if (error instanceof NotesError) {
    return { ok: false, error: publicProblem(error) }
  }
  if (error && error.name === 'SiYuanError') {
    const detail = {}
    if (error.code) detail.code = error.code
    if (error.data && typeof error.data === 'object' && typeof error.data.reason === 'string') {
      detail.reason = error.data.reason
    }
    return { ok: false, error: { code: error.code ?? 'siyuan_error', message: error.message, ...detail } }
  }
  return {
    ok: false,
    error: {
      code: 'internal_error',
      message: error instanceof Error ? error.message : String(error),
    },
  }
}

function stableAttrs(attrs) {
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return {}
  const result = {}
  for (const key of Object.keys(attrs).sort()) {
    if (VOLATILE_ATTRS.has(key)) continue
    if (typeof attrs[key] === 'string') result[key] = attrs[key]
  }
  return result
}

function sameStableAttrs(left, right) {
  return JSON.stringify(stableAttrs(left)) === JSON.stringify(stableAttrs(right))
}

function sameBlocks(left, right) {
  if (left.length !== right.length) return false
  return left.every((block, index) => (
    block.id === right[index].id
    && block.type === right[index].type
    && block.subType === right[index].subType
    && block.markdown === right[index].markdown
  ))
}

function publicBlock(block) {
  return { id: block.id, type: block.type, ...(block.subType ? { sub_type: block.subType } : {}), markdown: block.markdown }
}

function publicCard(area) {
  return {
    id: area.id,
    title: area.title,
    hpath: area.hpath,
    notebook: area.notebook,
    notebook_id: area.notebook_id,
    uri: `siyuan://blocks/${area.id}`,
  }
}

function failurePayload(error, fallbackCode = 'write_failed', fallbackMessage = '思源写入失败。') {
  if (error instanceof NotesError) return publicProblem(error)
  if (error && error.name === 'SiYuanError') {
    return {
      code: fallbackCode,
      message: error.message || fallbackMessage,
      ...(error.code ? { transport_code: error.code } : {}),
      ...(error.data && typeof error.data.reason === 'string' ? { reason: error.data.reason } : {}),
    }
  }
  return { code: fallbackCode, message: error instanceof Error ? error.message : String(error ?? fallbackMessage) }
}

function validateMarkdown(value, emptyCode = 'empty_markdown', tooLongCode = 'markdown_too_long') {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new NotesError(emptyCode, 'Markdown 内容不能为空。')
  }
  if ([...value].length > MAX_MARKDOWN_CODE_POINTS) {
    throw new NotesError(tooLongCode, `Markdown 内容不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
  }
  return value
}

export class SiYuanNotes {
  constructor(options) {
    this.client = options.client
    this.getConfig = options.getConfig
    this.generateId = options.generateId ?? generateNodeId
    this.now = options.now ?? (() => new Date())
    this.journal = options.journal ?? null
    this.generateOperationId = options.generateOperationId ?? (() => `op_${randomUUID()}`)
    this.generatePlanId = options.generatePlanId ?? (() => `plan_${randomUUID()}`)
    this._plans = new Map()
  }

  _now() {
    const value = this.now()
    return value instanceof Date ? value : new Date(value)
  }

  _cardPolicy() {
    const config = this.getConfig() ?? {}
    let vocabulary
    try {
      vocabulary = normalizeVocabulary(config.vocabulary ?? DEFAULT_VOCABULARY)
    } catch (error) {
      throw new NotesError('invalid_vocabulary', `插件配置的词表无效：${error.message}`)
    }
    return {
      titleTemplate: typeof config.titleTemplate === 'string' ? config.titleTemplate : DEFAULT_TITLE_TEMPLATE,
      vocabulary,
    }
  }

  _requireJournal() {
    if (!this.journal) throw new NotesError('journal_unavailable', '本机写入记录不可用，无法安全执行该操作。')
    return this.journal
  }

  async _childBlocks(cardId, signal) {
    return this.client.getChildBlocks(cardId, signal)
  }

  async _stableAttrs(id, signal) {
    return stableAttrs(await this.client.getBlockAttrs(id, signal))
  }

  async _cardInfo(cardId, signal) {
    let info
    try {
      info = await this.client.getBlockInfo(cardId, signal)
    } catch (error) {
      if (error && error.name === 'SiYuanError' && error.code === 'api_error') return null
      throw error
    }
    if (!info || typeof info !== 'object' || info.rootID !== cardId || typeof info.box !== 'string' || typeof info.path !== 'string') {
      return null
    }
    return {
      id: cardId,
      title: typeof info.rootTitle === 'string' ? info.rootTitle : '',
      box: info.box,
      notebook_id: info.box,
      path: info.path,
    }
  }

  async _resolveCard(input, options = {}) {
    const signal = options.signal
    const raw = typeof input === 'string' ? input.trim() : ''
    if (!raw) throw new NotesError('invalid_card', '必须指定要修改的卡片文档：文档 ID、完整标题或 hpath。')
    let area
    let notebooks = options.notebooks
    if (DOC_ID_RE.test(raw)) {
      if (!notebooks) notebooks = await this._notebooks(signal)
      const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]))
      let rows = await this._rowsById(raw, signal)
      if (rows.length > 0) {
        area = this._areaFromRow(rows[0], byId)
      } else {
        const info = await this._cardInfo(raw, signal)
        if (info) {
          let hpath = ''
          try {
            hpath = await this.client.getHPathById(raw, signal)
          } catch {
            // hpath is display metadata only; the ID still identifies the document safely.
          }
          const notebook = byId.get(info.notebook_id)
          area = {
            id: raw,
            title: info.title,
            hpath: hpath || `/${info.title}`,
            path: info.path,
            notebook: notebook?.name ?? '',
            notebook_id: info.notebook_id,
            notebook_closed: notebook?.closed === true || !notebook,
          }
          if (notebook?.closed === true) {
            throw new NotesError(
              'notebook_unavailable',
              `卡片文档「${area.title}」所在的笔记本已关闭，请先在思源中打开它。`,
              { destination: publicArea(area) },
            )
          }
          if (!notebook) {
            throw new NotesError('notebook_unavailable', `卡片文档「${area.title}」所在笔记本不可用。`)
          }
          return area
        }
      }
      if (!area) {
        throw new NotesError('card_not_found', `找不到卡片文档「${raw}」。请确认文档 ID 正确，或先用 siyuan_notes_list_areas 查找。`)
      }
    } else {
      try {
        area = await this.resolveArea(raw, { signal, ...(notebooks ? { notebooks } : {}) })
      } catch (error) {
        if (error instanceof NotesError && error.code === 'destination_not_found') {
          throw new NotesError('card_not_found', `找不到卡片文档「${raw}」。可先用 siyuan_notes_list_areas 查找准确标题或文档 ID。`, error.details)
        }
        if (error instanceof NotesError && error.code === 'destination_ambiguous') {
          throw new NotesError(
            'card_ambiguous',
            `「${raw}」对应多个文档，不能确定要修改哪一张卡片。请向用户确认候选，或改用文档 ID。`,
            { candidates: error.details.candidates },
          )
        }
        throw error
      }
    }
    if (area.notebook_closed) {
      throw new NotesError(
        'notebook_unavailable',
        `卡片文档「${area.title}」所在的笔记本已关闭或不可用，请先在思源中打开。`,
        { destination: publicArea(area) },
      )
    }
    return area
  }

  async _parentForArea(area, signal) {
    const segments = String(area.path ?? '').replace(/\.sy$/, '').split('/').filter(Boolean)
    let parentId = null
    if (segments.length >= 2) parentId = segments.at(-2)
    const parent = {
      id: parentId,
      title: null,
      hpath: null,
      notebook: area.notebook,
      notebook_id: area.notebook_id,
      path: null,
    }
    if (typeof area.hpath === 'string' && area.hpath.startsWith('/')) {
      const cut = area.hpath.lastIndexOf('/')
      parent.hpath = cut > 0 ? area.hpath.slice(0, cut) : '/'
    }
    if (parentId && DOC_ID_RE.test(parentId)) {
      try {
        const rows = await this._rowsById(parentId, signal)
        if (rows.length > 0) {
          const row = rows[0]
          parent.title = String(row.content ?? '')
          parent.hpath = String(row.hpath ?? parent.hpath ?? '')
          parent.path = String(row.path ?? '')
          parent.notebook_id = String(row.box ?? area.notebook_id)
        }
      } catch {
        // Parent title/hpath are informational; the ID remains sufficient for undo.
      }
    }
    return parent
  }

  async _notebooks(signal) {
    return this.client.lsNotebooks(signal)
  }

  _areaFromRow(row, notebooksById) {
    const notebookId = String(row.box ?? '')
    const notebook = notebooksById.get(notebookId)
    return {
      id: String(row.id ?? ''),
      title: String(row.content ?? ''),
      hpath: String(row.hpath ?? ''),
      path: String(row.path ?? ''),
      notebook: notebook?.name ?? '',
      notebook_id: notebookId,
      notebook_closed: notebook?.closed === true,
    }
  }

  async _rowsById(id, signal) {
    const stmt = `SELECT id, box, path, hpath, content, updated FROM blocks WHERE type = 'd' AND id = ${sqlText(id)} LIMIT 20`
    return this.client.querySql(stmt, signal)
  }

  async _rowsByField(field, value, signal) {
    const stmt = `SELECT id, box, path, hpath, content, updated FROM blocks WHERE type = 'd' AND ${field} = ${sqlText(value)} ORDER BY updated DESC LIMIT 20`
    return this.client.querySql(stmt, signal)
  }

  /** Search open-notebook documents by title or hpath, exact matches first. */
  async _findRows(query, limit, notebooks, signal) {
    const open = notebooks.filter((notebook) => !notebook.closed)
    if (open.length === 0) return []
    const boxes = open.map((notebook) => sqlText(notebook.id)).join(', ')
    const fields = 'id, box, path, hpath, content, updated'
    const order = 'ORDER BY updated DESC'
    let rows
    if (query) {
      const pattern = `%${escapeLike(query)}%`
      const sqlPattern = sqlText(pattern)
      const stmt = `SELECT ${fields} FROM blocks WHERE type = 'd' AND box IN (${boxes}) AND (content LIKE ${sqlPattern} ESCAPE '\\' OR hpath LIKE ${sqlPattern} ESCAPE '\\') ${order} LIMIT 200`
      rows = await this.client.querySql(stmt, signal)
    } else {
      const stmt = `SELECT ${fields} FROM blocks WHERE type = 'd' AND box IN (${boxes}) ${order} LIMIT ${Math.max(1, Math.min(200, limit))}`
      rows = await this.client.querySql(stmt, signal)
    }
    const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]))
    const areas = rows.map((row) => this._areaFromRow(row, byId))
    if (!query) return areas.slice(0, limit)

    const needle = query.toLocaleLowerCase()
    const score = (area) => {
      const title = area.title.toLocaleLowerCase()
      const hpath = area.hpath.toLocaleLowerCase()
      if (title === needle) return 0
      if (title.startsWith(needle)) return 1
      if (hpath === needle || hpath === `/${needle}`) return 2
      if (title.includes(needle)) return 3
      return 4
    }
    return areas
      .map((area, index) => ({ area, index, score: score(area) }))
      .sort((left, right) => left.score - right.score || left.index - right.index)
      .slice(0, limit)
      .map(({ area }) => area)
  }

  /** Resolve a user/model-supplied document ID, hpath, or exact title. */
  async resolveArea(input, options = {}) {
    const signal = options.signal
    const raw = typeof input === 'string' ? input.trim() : ''
    if (!raw) {
      throw new NotesError(
        'no_destination',
        '没有可用的存放区域。请先在 DSH「插件」页的「思源卡片笔记」设置中填写默认存放区域，或在调用时传入 destination（目标文档 ID、完整标题或 hpath）。',
      )
    }
    const notebooks = options.notebooks ?? await this._notebooks(signal)
    const notebooksById = new Map(notebooks.map((notebook) => [notebook.id, notebook]))

    let rows = []
    if (DOC_ID_RE.test(raw)) {
      rows = await this._rowsById(raw, signal)
    } else {
      const titleVariants = [raw]
      const wrapped = raw.match(/^《(.+)》$/)
      if (wrapped) titleVariants.push(wrapped[1].trim())
      for (const candidateTitle of titleVariants) {
        if (!candidateTitle) continue
        if (candidateTitle.startsWith('/')) {
          rows = await this._rowsByField('hpath', candidateTitle, signal)
        } else {
          rows = await this._rowsByField('content', candidateTitle, signal)
          if (rows.length === 0) rows = await this._rowsByField('hpath', `/${candidateTitle}`, signal)
        }
        if (rows.length > 0) break
      }
    }

    if (rows.length === 0) {
      let candidates = []
      try {
        candidates = (await this._findRows(raw.replace(/^\/+/, ''), 5, notebooks, signal)).map(publicArea)
      } catch {
        // A failed suggestion lookup must not hide the actual resolution error.
      }
      throw new NotesError(
        'destination_not_found',
        `找不到目标文档「${raw}」。可先调用 siyuan_notes_list_areas 查找准确标题，或直接使用文档 ID。`,
        candidates.length > 0 ? { candidates } : {},
      )
    }

    const matches = rows.map((row) => this._areaFromRow(row, notebooksById))
    if (matches.length > 1) {
      throw new NotesError(
        'destination_ambiguous',
        `「${raw}」对应多个文档，不能确定要放到哪一个。请向用户确认，或改用文档 ID。`,
        { candidates: matches.slice(0, 8).map(publicArea) },
      )
    }

    const area = matches[0]
    if (area.notebook_closed || !notebooksById.has(area.notebook_id)) {
      throw new NotesError(
        'notebook_unavailable',
        `目标文档「${area.title}」所在的笔记本「${area.notebook || area.notebook_id}」已关闭或不可用。请先在思源中打开该笔记本。`,
        { destination: publicArea(area) },
      )
    }
    return area
  }

  async listAreas(args = {}, options = {}) {
    const signal = options.signal ?? args.signal
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if ([...query].length > MAX_QUERY_CODE_POINTS) {
      throw new NotesError('query_too_long', `查找关键词不能超过 ${MAX_QUERY_CODE_POINTS} 个字符。`)
    }
    const limit = clampLimit(args.limit)
    const notebooks = await this._notebooks(signal)
    const areas = await this._findRows(query, limit, notebooks, signal)

    let defaultArea = null
    let defaultProblem = null
    const destination = readDefaultDestination(this.getConfig)
    if (!destination) {
      defaultProblem = {
        code: 'no_destination',
        message: '尚未设置默认存放区域；仍可在每次调用时用 destination 指定目标文档。',
      }
    } else {
      try {
        defaultArea = publicArea(await this.resolveArea(destination, { notebooks, signal }))
      } catch (error) {
        if (error instanceof NotesError) defaultProblem = publicProblem(error)
        else throw error
      }
    }
    return {
      ok: true,
      default_area: defaultArea,
      ...(defaultProblem ? { default_problem: defaultProblem } : {}),
      areas: areas.map(publicArea),
    }
  }

  async _directChildren(area, signal) {
    // listDocsByPath reads the document tree directly, so it also sees a child
    // that was created moments ago and is not in the SQL index yet.
    const files = await this.client.listDocsByPath(area.notebook_id, area.path, signal)
    return files
      .filter((file) => file && typeof file.id === 'string')
      .map((file) => {
        const title = String(file.name ?? file.title ?? file.content ?? '')
        return {
          id: file.id,
          title,
          hpath: `${area.hpath}/${title}`,
          path: String(file.path ?? ''),
          notebook: area.notebook,
          notebook_id: area.notebook_id,
          notebook_closed: false,
        }
      })
  }

  async createCard(args = {}, options = {}) {
    const signal = options.signal ?? args.signal
    const now = this._now()
    const policy = this._cardPolicy()
    const source = normalizeSource(args.source, now)
    const metadata = resolveMetadata(args, policy.vocabulary, { now, source })
    if (typeof args.title !== 'string') throw new NotesError('invalid_title', '卡片标题必须是文本。')
    const title = renderCardTitle(policy.titleTemplate, {
      title: args.title,
      now,
      source: source?.title,
      type: metadata.properties.type,
    })
    if (typeof args.markdown !== 'string' || args.markdown.trim().length === 0) {
      throw new NotesError('empty_markdown', '卡片正文不能为空，请先把要保存的知识点整理成 Markdown。')
    }
    if ([...args.markdown].length > MAX_MARKDOWN_CODE_POINTS) {
      throw new NotesError('markdown_too_long', `卡片正文不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
    }
    const body = source ? appendMarkdownSection(args.markdown, renderSourceSection(source)) : args.markdown
    if ([...body].length > MAX_MARKDOWN_CODE_POINTS) {
      throw new NotesError('markdown_too_long', `加入来源小节后，卡片正文不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
    }
    return this._createPrepared({
      args,
      signal,
      now,
      title,
      body,
      source,
      metadata,
      metadataRequested: args.tags !== undefined || args.properties !== undefined,
    })
  }

  async createExcerpt(args = {}, options = {}) {
    const signal = options.signal ?? args.signal
    const now = this._now()
    const policy = this._cardPolicy()
    const excerpt = normalizeExcerpt(args.excerpt)
    const annotation = normalizeAnnotation(args.annotation)
    const source = normalizeSource(args.source, now)
    const metadata = resolveMetadata(args, policy.vocabulary, { now, source, defaultType: '摘录' })
    if (typeof args.title !== 'string') throw new NotesError('invalid_title', '卡片标题必须是文本。')
    const title = renderCardTitle(policy.titleTemplate, {
      title: args.title,
      now,
      source: source?.title,
      type: metadata.properties.type,
    })
    const body = renderExcerptMarkdown(excerpt, annotation, source)
    if ([...body].length > MAX_MARKDOWN_CODE_POINTS) {
      throw new NotesError('markdown_too_long', `摘录卡片正文不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
    }
    return this._createPrepared({
      args,
      signal,
      now,
      title,
      body,
      source,
      metadata,
      metadataRequested: true,
    })
  }

  /**
   * Shared create path for save_card and save_excerpt. A created document stays
   * created even if metadata or journal persistence fails; those outcomes are
   * reported as partial failures, never as overall success.
   */
  async _createPrepared({ args, signal, now, title, body, source, metadata, metadataRequested }) {
    const explicit = typeof args.destination === 'string' ? args.destination.trim() : ''
    const defaultDestination = readDefaultDestination(this.getConfig)
    const destination = explicit || defaultDestination
    const destinationSource = explicit ? 'explicit' : 'default'
    if (!destination) {
      throw new NotesError(
        'no_destination',
        '还没有指定存放区域。请先在 DSH「插件」页的「思源卡片笔记」设置中填写默认存放区域，或在调用时传入 destination（目标文档 ID、完整标题或 hpath）。',
      )
    }

    const area = await this.resolveArea(destination, { signal })
    const children = await this._directChildren(area, signal)
    const existing = children.find((child) => child.title === title)
    if (existing) {
      throw new NotesError(
        'duplicate_title',
        `目标文档「${area.title}」下已存在同名子文档「${title}」，未重复创建，也未修改原文档。请先告知用户已有同名文档，由用户决定是否换标题；不要自动改名重试。`,
        { existing: publicArea(existing) },
      )
    }

    let generatedId = this.generateId()
    let created = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        created = await this.client.createDocByParent({
          notebook: area.notebook_id,
          parentID: area.id,
          id: generatedId,
          title: { format: 'plain', text: title },
          markdown: body,
          nameConditions: [{ parentID: area.id, title, expectedID: null }],
        }, signal)
        break
      } catch (error) {
        if (error && error.name === 'SiYuanError') {
          const reason = error.data && typeof error.data === 'object' ? error.data.reason : undefined
          if (reason === 'documentIDConflict' && attempt < 2) {
            generatedId = this.generateId()
            continue
          }
          if (reason === 'planChanged') {
            let duplicate
            try {
              const nowChildren = await this._directChildren(area, signal)
              duplicate = nowChildren.find((child) => child.title === title)
            } catch {
              // Ignore the follow-up lookup; report the original creation failure below.
            }
            const messageSaysDuplicate = typeof error.message === 'string'
              && /document name matches changed/i.test(error.message)
            if (duplicate || messageSaysDuplicate) {
              throw new NotesError(
                'duplicate_title',
                `目标文档「${area.title}」下已存在同名子文档「${title}」，未重复创建，也未修改原文档。请先告知用户已有同名文档，由用户决定是否换标题；不要自动改名重试。`,
                duplicate ? { existing: publicArea(duplicate) } : {},
              )
            }
          }
          if (reason === 'invalidTitle') {
            throw new NotesError('invalid_title', `思源拒绝了这个标题：${error.message}`, { reason })
          }
          if (reason === 'parentUnavailable') {
            throw new NotesError('destination_unavailable', '目标父文档已不可用（可能已被移动、删除，或所在笔记本已关闭）。请重新选择存放区域。', { reason })
          }
          if (reason === 'writeFailed' || reason === 'unknown') throw error
          throw new NotesError('creation_failed', `思源未能创建卡片：${error.message}`, { reason })
        }
        throw error
      }
    }

    const result = created
    const resultId = typeof result === 'string' ? result : result && typeof result.id === 'string' ? result.id : generatedId
    const document = result && typeof result === 'object' && result.document && typeof result.document === 'object'
      ? result.document : {}
    const hpath = typeof document.displayPath === 'string' && document.displayPath
      ? document.displayPath
      : typeof document.hpath === 'string' && document.hpath
        ? document.hpath
        : `${area.hpath}/${title}`
    const card = {
      id: resultId,
      title: typeof document.title === 'object' && document.title && typeof document.title.text === 'string'
        ? document.title.text : title,
      hpath,
      notebook: area.notebook,
      notebook_id: area.notebook_id,
      uri: `siyuan://blocks/${resultId}`,
    }
    const response = { ok: true, created: true, card, parent: publicArea(area), destination_source: destinationSource }

    const metadataAttrs = metadataToSiYuanAttrs(metadata)
    const hasMetadata = Object.keys(metadataAttrs).length > 0
    let attrsAfter = null
    let applied = null
    let metadataProblem = null
    if (hasMetadata) {
      try {
        await this.client.setBlockAttrs(resultId, metadataAttrs, signal)
      } catch (error) {
        metadataProblem = failurePayload(error, 'metadata_write_failed', '卡片已创建，但写入标签或属性失败。')
      }
      if (!metadataProblem) {
        try {
          attrsAfter = await this.client.getBlockAttrs(resultId, signal)
          applied = readAppliedMetadata(attrsAfter, metadata)
          if (!matchesRequestedMetadata(applied, metadata)) {
            metadataProblem = {
              code: 'metadata_verify_failed',
              message: '卡片已创建，但思源返回的标签或属性与请求不一致，不能视为完整成功。',
            }
          }
        } catch (error) {
          metadataProblem = failurePayload(error, 'metadata_verify_failed', '卡片已创建，但无法核对刚写入的标签或属性。')
        }
      }
      if (metadataProblem && attrsAfter === null) {
        try {
          attrsAfter = await this.client.getBlockAttrs(resultId, signal)
          applied = readAppliedMetadata(attrsAfter, metadata)
        } catch {
          // Neither the write nor a later read could establish what was applied.
        }
      }
    }

    let operationId
    let journalProblem = null
    if (this.journal) {
      let complete = false
      let snapshotChildren = null
      let snapshotAttrs = null
      try {
        snapshotChildren = await this._childBlocks(resultId, signal)
        if (attrsAfter === null) attrsAfter = await this.client.getBlockAttrs(resultId, signal)
        snapshotAttrs = stableAttrs(attrsAfter)
        complete = true
      } catch {
        // Record the write with complete:false so undo refuses instead of deleting blindly.
      }
      let info = null
      try { info = await this._cardInfo(resultId, signal) } catch {}
      const cardPath = info?.path ?? `${String(area.path).replace(/\.sy$/, '')}/${resultId}.sy`
      const entry = {
        id: this.generateOperationId(),
        at: now.toISOString(),
        type: 'create',
        status: 'applied',
        card: { ...card, path: cardPath, notebook_id: area.notebook_id },
        parent: {
          ...publicArea(area),
          path: area.path,
          ...(info?.box && info.box !== area.notebook_id ? { notebook_id: info.box } : {}),
        },
        snapshot: {
          complete,
          children: snapshotChildren,
          attrs: snapshotAttrs,
          child_docs: [],
        },
      }
      try {
        this.journal.append(entry)
        operationId = entry.id
      } catch (error) {
        journalProblem = failurePayload(error, 'journal_unavailable', '卡片已创建，但无法保存本机撤销记录。')
      }
    }

    if (metadataRequested || hasMetadata) {
      if (metadataProblem) {
        response.requested = { tags: metadata.tags, properties: metadata.properties }
        response.applied = applied
      } else {
        const effectiveApplied = applied ?? { tags: [], properties: {} }
        response.tags = effectiveApplied.tags
        response.properties = effectiveApplied.properties
      }
    }
    if (operationId) response.operation_id = operationId
    if (metadataProblem) {
      response.ok = false
      response.partial = true
      response.error = metadataProblem
      if (journalProblem) response.journal_error = journalProblem
      return response
    }
    if (journalProblem) {
      response.ok = false
      response.partial = true
      response.error = journalProblem
      return response
    }
    return response
  }

  /* --------------------------- A4: append / revise --------------------------- */

  async planUpdate(args = {}, options = {}) {
    const signal = options.signal ?? args.signal
    const action = args.action
    if (action !== 'append' && action !== 'replace') {
      throw new NotesError('invalid_action', 'action 必须是 "append"（追加）或 "replace"（修订单个块）。')
    }
    if (typeof args.card !== 'string' || !args.card.trim()) {
      throw new NotesError('invalid_card', '必须用 card 指定要修改的卡片文档：文档 ID、完整标题或 hpath。')
    }
    const area = await this._resolveCard(args.card, { signal })
    const card = publicCard(area)

    if (action === 'replace' && (args.block_id === undefined || args.block_id === null || args.block_id === '')) {
      const children = await this._childBlocks(area.id, signal)
      const candidates = children.map((block, index) => {
        const points = [...block.markdown]
        const truncated = points.length > 500
        return {
          index,
          block_id: block.id,
          type: block.type,
          ...(block.subType ? { sub_type: block.subType } : {}),
          preview: truncated ? `${points.slice(0, 500).join('')}…` : block.markdown,
          markdown_length: points.length,
        }
      })
      return {
        ok: true,
        needs_block_selection: true,
        action: 'replace',
        card,
        candidates,
        hint: '请把候选块展示给用户，让用户明确选择 block_id；拿到 block_id 和 markdown 后再调用本工具生成修订预览。不要自行猜测要改哪一块。',
      }
    }

    const now = this._now()
    const markdown = validateMarkdown(args.markdown)
    let plan
    if (action === 'append') {
      const heading = normalizeAppendHeading(args.heading)
      const renderedMarkdown = renderAppendMarkdown(markdown, heading)
      if ([...renderedMarkdown].length > MAX_MARKDOWN_CODE_POINTS) {
        throw new NotesError('markdown_too_long', `追加内容（含小标题）不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
      }
      const beforeChildren = await this._childBlocks(area.id, signal)
      plan = {
        id: this.generatePlanId(),
        createdAt: now,
        expiresAt: new Date(now.getTime() + PLAN_TTL_MS),
        action: 'append',
        card: area,
        parent: await this._parentForArea(area, signal),
        markdown,
        heading,
        renderedMarkdown,
        beforeChildren,
      }
    } else {
      if (typeof args.block_id !== 'string' || !DOC_ID_RE.test(args.block_id.trim())) {
        throw new NotesError('invalid_block_id', '修订必须提供思源块 ID（block_id），不能按全文搜索或标题猜测。')
      }
      const blockId = args.block_id.trim()
      if (blockId === area.id) {
        throw new NotesError('invalid_block_id', '不能把整篇文档当作单个块覆盖；请不带 block_id 先列出候选内容块，再由用户选择。')
      }
      const children = await this._childBlocks(area.id, signal)
      const target = children.find((block) => block.id === blockId)
      if (!target) {
        throw new NotesError(
          'block_not_found',
          `在文档《${area.title}》的直接内容块中找不到块 ${blockId}。不会按全文模糊搜索替换；请先不带 block_id 列出候选块，由用户确认或提供正确块 ID。`,
        )
      }
      if (target.markdown.trim() === markdown.trim()) {
        throw new NotesError('no_change', '修订后的内容与原块相同，未创建写入计划。')
      }
      plan = {
        id: this.generatePlanId(),
        createdAt: now,
        expiresAt: new Date(now.getTime() + PLAN_TTL_MS),
        action: 'replace',
        card: area,
        parent: await this._parentForArea(area, signal),
        blockId,
        markdown,
        beforeMarkdown: target.markdown,
        beforeAttrs: await this._stableAttrs(blockId, signal),
        beforeType: target.type,
        beforeSubType: target.subType,
        beforeChildren: children,
      }
    }
    this._plans.set(plan.id, plan)
    const preview = action === 'append'
      ? {
          action: 'append',
          summary: `将在文档《${area.title}》末尾追加以下内容：`,
          card,
          target: 'document_end',
          markdown: plan.renderedMarkdown,
          note: '只追加新块；不修改已有正文、标题、标签或属性。',
        }
      : {
          action: 'replace',
          summary: `将修订文档《${area.title}》中的单个内容块 ${plan.blockId}：`,
          card,
          block_id: plan.blockId,
          before: plan.beforeMarkdown,
          after: plan.markdown,
          note: '只替换这个块的内容；不重命名文档，不修改其他块、标签或属性。',
        }
    return {
      ok: true,
      plan_id: plan.id,
      expires_at: plan.expiresAt.toISOString(),
      preview,
      confirmation_required: true,
      next_step: '必须先把 preview 原样展示给用户并取得明确确认；只有用户确认后，才能调用 siyuan_notes_apply_update 并传 confirmed:true。不得自行确认或跳过预览。',
    }
  }

  async applyUpdate(args = {}, options = {}) {
    const signal = options.signal ?? args.signal
    const journal = this._requireJournal()
    if (args.confirmed !== true) {
      throw new NotesError('confirmation_required', '写入前必须先展示 siyuan_notes_plan_update 返回的 preview，并由用户明确确认；调用时传 confirmed:true。')
    }
    const planId = typeof args.plan_id === 'string' ? args.plan_id.trim() : ''
    if (!planId) throw new NotesError('invalid_plan', '缺少 plan_id；请先调用 siyuan_notes_plan_update 生成预览。')
    const plan = this._plans.get(planId)
    if (!plan) {
      throw new NotesError('plan_not_found', '找不到这个修改计划；计划已使用、已过期或插件已重启。请重新生成预览并让用户确认。')
    }
    // A plan is single-use even if the write below fails.
    this._plans.delete(planId)
    const now = this._now()
    if (now.getTime() > plan.expiresAt.getTime()) {
      throw new NotesError('plan_expired', '这个修改预览已过期。请重新读取当前内容、生成新预览并请用户确认。')
    }

    const info = await this._cardInfo(plan.card.id, signal)
    if (!info || info.box !== plan.card.notebook_id || info.path !== plan.card.path || info.title !== plan.card.title) {
      throw new NotesError('plan_stale', '预览之后目标文档已被移动、重命名、删除或属性变化；未写入任何内容。请重新生成预览。', { reason: 'card_changed' })
    }
    const currentChildren = await this._childBlocks(plan.card.id, signal)

    if (plan.action === 'append') {
      if (!sameBlocks(plan.beforeChildren, currentChildren)) {
        throw new NotesError('plan_stale', '预览之后目标文档的内容已发生变化；未写入任何内容。请重新读取并生成新的预览。', { reason: 'document_changed' })
      }
      await this.client.appendBlock({ parentID: plan.card.id, dataType: 'markdown', data: plan.renderedMarkdown }, signal)
      const afterChildren = await this._childBlocks(plan.card.id, signal)
      const beforeIds = new Set(plan.beforeChildren.map((block) => block.id))
      const appended = afterChildren.filter((block) => !beforeIds.has(block.id))
      if (appended.length === 0) {
        throw new NotesError('append_unverified', '思源返回成功，但没有读到本次追加的新块；未记录为成功写入，请先检查文档。')
      }
      const appendedBlocks = []
      for (const block of appended) {
        appendedBlocks.push({ ...block, attrs: await this._stableAttrs(block.id, signal) })
      }
      const entry = {
        id: this.generateOperationId(),
        at: now.toISOString(),
        type: 'append',
        status: 'applied',
        card: { ...publicCard(plan.card), path: plan.card.path },
        parent: plan.parent,
        details: {
          heading: plan.heading ?? null,
          requested_markdown: plan.markdown,
          rendered_markdown: plan.renderedMarkdown,
          appended_blocks: appendedBlocks,
          removed_block_ids: [],
        },
      }
      let operationId
      try {
        journal.append(entry)
        operationId = entry.id
      } catch (error) {
        return {
          ok: false,
          updated: true,
          partial: true,
          action: 'append',
          card: publicCard(plan.card),
          block_ids: appended.map((block) => block.id),
          blocks: appended.map(publicBlock),
          summary: `已向《${plan.card.title}》末尾追加 ${appended.length} 个块，但无法保存本机撤销记录。`,
          error: failurePayload(error, 'journal_unavailable', '无法保存本机撤销记录。'),
        }
      }
      return {
        ok: true,
        updated: true,
        action: 'append',
        card: publicCard(plan.card),
        block_ids: appended.map((block) => block.id),
        blocks: appended.map(publicBlock),
        summary: `已向《${plan.card.title}》末尾追加 ${appended.length} 个内容块。`,
        operation_id: operationId,
      }
    }

    const target = currentChildren.find((block) => block.id === plan.blockId)
    if (!target || target.markdown !== plan.beforeMarkdown || target.type !== plan.beforeType || target.subType !== plan.beforeSubType) {
      throw new NotesError('plan_stale', '预览之后要修订的块已被用户改动；未写入任何内容。请重新读取并生成新的预览。', { reason: 'block_changed' })
    }
    const currentAttrs = await this._stableAttrs(plan.blockId, signal)
    if (!sameStableAttrs(currentAttrs, plan.beforeAttrs)) {
      throw new NotesError('plan_stale', '预览之后要修订的块属性已变化；未写入任何内容。请重新生成预览。', { reason: 'block_changed' })
    }
    await this.client.updateBlock({ id: plan.blockId, dataType: 'markdown', data: plan.markdown }, signal)

    let afterBlock = null
    let afterAttrs = null
    let verifyProblem = null
    try {
      const afterChildren = await this._childBlocks(plan.card.id, signal)
      afterBlock = afterChildren.find((block) => block.id === plan.blockId) ?? null
      if (!afterBlock) {
        verifyProblem = { code: 'update_unverified', message: '思源收到修订请求，但重新读取时找不到目标块；请人工检查文档。' }
      } else {
        afterAttrs = await this._stableAttrs(plan.blockId, signal)
      }
    } catch (error) {
      verifyProblem = failurePayload(error, 'update_unverified', '思源收到修订请求，但无法重新读取确认结果；请人工检查文档。')
    }
    const effectiveMarkdown = afterBlock?.markdown ?? plan.markdown
    const entry = {
      id: this.generateOperationId(),
      at: now.toISOString(),
      type: 'replace',
      status: 'applied',
      card: { ...publicCard(plan.card), path: plan.card.path },
      parent: plan.parent,
      details: {
        block_id: plan.blockId,
        old_markdown: plan.beforeMarkdown,
        new_markdown: effectiveMarkdown,
        old_attrs: plan.beforeAttrs,
        new_attrs: afterAttrs,
        block_type: afterBlock?.type ?? plan.beforeType,
        block_subType: afterBlock?.subType ?? plan.beforeSubType,
        verified: !verifyProblem && afterBlock !== null && afterAttrs !== null,
      },
    }
    let operationId
    let journalProblem = null
    try {
      journal.append(entry)
      operationId = entry.id
    } catch (error) {
      journalProblem = failurePayload(error, 'journal_unavailable', '无法保存本机撤销记录。')
    }
    const block = afterBlock ? publicBlock(afterBlock) : { id: plan.blockId, type: plan.beforeType, ...(plan.beforeSubType ? { sub_type: plan.beforeSubType } : {}), markdown: effectiveMarkdown }
    const base = {
      action: 'replace',
      card: publicCard(plan.card),
      block_id: plan.blockId,
      block_ids: [plan.blockId],
      blocks: [block],
      ...(operationId ? { operation_id: operationId } : {}),
    }
    if (verifyProblem || journalProblem) {
      return {
        ok: false,
        updated: true,
        partial: true,
        ...base,
        summary: `已向《${plan.card.title}》的块 ${plan.blockId} 提交修订，但未能完整确认或记录本次写入。`,
        error: verifyProblem ?? journalProblem,
        ...(verifyProblem && journalProblem ? { journal_error: journalProblem } : {}),
      }
    }
    return {
      ok: true,
      updated: true,
      ...base,
      summary: `已修订《${plan.card.title}》中的块 ${plan.blockId}；其他块、标题、标签和属性未改动。`,
    }
  }

  /* ------------------------------ A6: undo last ------------------------------ */

  _undoConflict(message, reason, extra = {}) {
    const error = new NotesError('undo_conflict', message, { reason, ...extra })
    return error
  }

  async undoLast(options = {}) {
    const signal = options.signal
    const journal = this._requireJournal()
    const latest = journal.latest()
    if (!latest) throw new NotesError('nothing_to_undo', '本机没有可撤销的插件写入记录。')
    if (latest.status === 'undone') {
      throw new NotesError(
        'already_undone',
        '最近一次写入已经撤销过，不能再次撤销。本工具不会自动继续撤销更早的操作。',
        { reason: 'already_undone', operation_id: latest.id, operation_type: latest.type },
      )
    }
    if (latest.status !== 'applied') {
      throw new NotesError('unsupported_operation', `最近一次操作的状态是「${latest.status}」，无法撤销。`, { reason: 'unsupported_status' })
    }
    if (latest.action === 'edit' || latest.action === 'metadata') {
      throw new NotesError('unsupported_operation', '本插件目前不支持自动撤销标签或属性变更。', { reason: 'metadata_not_undoable' })
    }
    if (!['create', 'append', 'replace'].includes(latest.type)) {
      throw new NotesError('unsupported_operation', `未知操作类型「${latest.type}」，无法撤销。`, { reason: 'unsupported_type' })
    }
    const now = this._now()
    const undoneAt = now.toISOString()
    const publicEntryCard = (card) => ({
      id: card.id,
      title: card.title,
      hpath: card.hpath,
      notebook: card.notebook,
      notebook_id: card.notebook_id,
      uri: `siyuan://blocks/${card.id}`,
    })
    const finish = (extra = {}) => {
      try {
        journal.update(latest.id, { status: 'undone', undone_at: undoneAt, ...extra })
        return null
      } catch (error) {
        return failurePayload(error, 'journal_unavailable', '内容已撤销，但无法更新本机撤销状态。')
      }
    }

    /* Creating a card is undone by deleting only that new document. */
    if (latest.type === 'create') {
      const { card, parent, snapshot } = latest
      if (!parent || typeof parent.path !== 'string' || !card || typeof card.id !== 'string') {
        throw this._undoConflict('撤销记录缺少新建卡片的位置信息，无法安全删除。未改动任何内容。', 'snapshot_unavailable')
      }
      if (!snapshot || snapshot.complete !== true || !Array.isArray(snapshot.children) || !snapshot.attrs) {
        throw this._undoConflict('新建卡片时未能保存完整快照，无法确认用户是否修改过它。未删除任何内容。', 'snapshot_unavailable')
      }
      let parentChildren
      try {
        parentChildren = await this._directChildren({ ...parent, notebook_closed: false }, signal)
      } catch (error) {
        throw this._undoConflict(`无法确认卡片当前状态：${error.message}。未删除任何内容。`, 'card_unverifiable')
      }
      const child = parentChildren.find((item) => item.id === card.id)
      if (!child) {
        throw this._undoConflict(`新建的卡片《${card.title}》已不在原父文档下（可能已被删除或移动）。未改动任何内容。`, 'card_missing')
      }
      if (child.title !== card.title) {
        throw this._undoConflict(`新建的卡片标题已被修改为「${child.title}」；为避免误删用户修改，未执行撤销。`, 'title_changed')
      }
      let currentBlocks
      try {
        currentBlocks = await this._childBlocks(card.id, signal)
      } catch (error) {
        throw this._undoConflict(`无法读取卡片内容，不能确认是否被改动：${error.message}。未删除任何内容。`, 'card_unverifiable')
      }
      if (!sameBlocks(snapshot.children, currentBlocks)) {
        throw this._undoConflict(`新建的卡片《${card.title}》内容或块结构已被用户修改；为避免误删新内容，未执行撤销。`, 'card_changed')
      }
      let currentAttrs
      try {
        currentAttrs = await this._stableAttrs(card.id, signal)
      } catch (error) {
        throw this._undoConflict(`无法读取卡片属性，不能确认是否被改动：${error.message}。未删除任何内容。`, 'card_unverifiable')
      }
      if (!sameStableAttrs(snapshot.attrs, currentAttrs)) {
        throw this._undoConflict(`新建的卡片《${card.title}》标签或其他属性已被修改；为避免误删用户修改，未执行撤销。`, 'attributes_changed')
      }
      let childDocs
      try {
        childDocs = await this.client.listDocsByPath(card.notebook_id, child.path || card.path, signal)
      } catch (error) {
        throw this._undoConflict(`无法确认卡片下是否新增了子文档：${error.message}。未删除任何内容。`, 'card_unverifiable')
      }
      if (Array.isArray(childDocs) && childDocs.length > 0) {
        throw this._undoConflict(`新建的卡片《${card.title}》下已经出现子文档；为避免误删，未执行撤销。`, 'child_docs_changed')
      }
      try {
        await this.client.removeDocById(card.id, signal)
      } catch (error) {
        throw new NotesError('undo_failed', `删除新建卡片失败：${error.message}`, { reason: 'delete_failed' })
      }
      let afterChildren = null
      try { afterChildren = await this._directChildren({ ...parent, notebook_closed: false }, signal) } catch {}
      if (Array.isArray(afterChildren) && afterChildren.some((item) => item.id === card.id)) {
        throw new NotesError('undo_failed', '思源返回删除成功，但卡片仍出现在原父文档下；请人工检查。', { reason: 'delete_unverified' })
      }
      const journalProblem = finish()
      const base = {
        undone: true,
        operation_id: latest.id,
        action: 'create',
        card: publicEntryCard(card),
        removed_document_id: card.id,
        summary: `已删除本插件新建的卡片《${card.title}》。`,
      }
      if (journalProblem) return { ok: false, partial: true, ...base, error: journalProblem }
      return { ok: true, ...base }
    }

    /* Appending is undone by deleting only the blocks introduced by that append. */
    if (latest.type === 'append') {
      const { card, details } = latest
      const appended = details && Array.isArray(details.appended_blocks) ? details.appended_blocks : []
      if (!card || typeof card.id !== 'string' || appended.length === 0) {
        throw this._undoConflict('撤销记录缺少本次追加的块信息，无法安全撤销。未改动任何内容。', 'snapshot_unavailable')
      }
      const alreadyRemoved = Array.isArray(details.removed_block_ids) ? details.removed_block_ids : []
      const remaining = appended.filter((block) => !alreadyRemoved.includes(block.id))
      if (remaining.length === 0) {
        throw this._undoConflict('本次追加的块已不在撤销记录中；未改动任何内容。', 'block_missing')
      }
      const info = await this._cardInfo(card.id, signal)
      if (!info) {
        throw this._undoConflict(`卡片《${card.title}》已不存在，无法撤销追加。未改动任何内容。`, 'card_missing')
      }
      if (info.title !== card.title || info.path !== card.path || info.box !== card.notebook_id) {
        throw this._undoConflict(`卡片《${card.title}》在追加后已被重命名或移动；为避免误删用户内容，未执行撤销。`, 'card_changed')
      }
      let current
      try { current = await this._childBlocks(card.id, signal) } catch (error) {
        throw this._undoConflict(`无法读取卡片当前内容：${error.message}。未改动任何内容。`, 'block_unverifiable')
      }
      const byId = new Map(current.map((block) => [block.id, block]))
      for (const saved of remaining) {
        const actual = byId.get(saved.id)
        if (!actual) {
          throw this._undoConflict(`本次追加的块 ${saved.id} 已不存在（可能被用户删除）；为避免误删其他内容，未执行撤销。`, 'block_missing')
        }
        if (actual.markdown !== saved.markdown || actual.type !== saved.type || actual.subType !== saved.subType) {
          throw this._undoConflict(`本次追加的块 ${saved.id} 已被用户修改；为避免误删新内容，未执行撤销。`, 'block_changed')
        }
        let attrs
        try { attrs = await this._stableAttrs(saved.id, signal) } catch (error) {
          throw this._undoConflict(`无法读取追加块 ${saved.id} 的属性：${error.message}。未改动任何内容。`, 'block_unverifiable')
        }
        if (!sameStableAttrs(saved.attrs, attrs)) {
          throw this._undoConflict(`本次追加的块 ${saved.id} 的属性已被用户修改；为避免误删修改，未执行撤销。`, 'block_changed')
        }
      }
      const removedNow = []
      try {
        for (const saved of remaining) {
          await this.client.deleteBlock(saved.id, signal)
          removedNow.push(saved.id)
        }
      } catch (error) {
        const removedIds = [...alreadyRemoved, ...removedNow]
        if (removedNow.length > 0) {
          try { journal.update(latest.id, { details: { removed_block_ids: removedIds } }) } catch {}
        }
        throw new NotesError(
          'undo_partial',
          removedNow.length > 0
            ? `撤销追加时只删除了部分本次新增的块（${removedNow.join('、')}）；未删除用户内容，可稍后重试撤销剩余块。`
            : `删除本次追加的块失败：${error.message}；未删除任何内容。`,
          {
            reason: removedNow.length > 0 ? 'partial' : 'delete_failed',
            ...(removedNow.length > 0 ? { removed_block_ids: removedIds, remaining_block_ids: remaining.filter((block) => !removedIds.includes(block.id)).map((block) => block.id) } : {}),
          },
        )
      }
      const allRemoved = [...alreadyRemoved, ...removedNow]
      const journalProblem = finish({ details: { removed_block_ids: allRemoved } })
      const base = {
        undone: true,
        operation_id: latest.id,
        action: 'append',
        card: publicEntryCard(card),
        removed_block_ids: allRemoved,
        summary: `已撤销最近一次追加：从《${card.title}》删除本次追加的 ${allRemoved.length} 个块，其他内容未动。`,
      }
      if (journalProblem) return { ok: false, partial: true, ...base, error: journalProblem }
      return { ok: true, ...base }
    }

    /* Replacing a block is undone by restoring its exact saved Markdown. */
    const { card, details } = latest
    if (!details || details.verified !== true || typeof details.block_id !== 'string'
      || typeof details.old_markdown !== 'string' || typeof details.new_markdown !== 'string'
      || !details.new_attrs || !card || typeof card.id !== 'string') {
      throw this._undoConflict('修订记录缺少可核对的旧内容或完成快照，无法安全恢复。未改动任何内容。', 'snapshot_unavailable')
    }
    const info = await this._cardInfo(card.id, signal)
    if (!info) {
      throw this._undoConflict(`卡片《${card.title}》已不存在，无法撤销修订。未改动任何内容。`, 'card_missing')
    }
    if (info.title !== card.title || info.path !== card.path || info.box !== card.notebook_id) {
      throw this._undoConflict(`卡片《${card.title}》在修订后已被重命名或移动；为避免误操作，未执行撤销。`, 'card_changed')
    }
    let current
    try { current = await this._childBlocks(card.id, signal) } catch (error) {
      throw this._undoConflict(`无法读取卡片当前内容：${error.message}。未改动任何内容。`, 'block_unverifiable')
    }
    const block = current.find((item) => item.id === details.block_id)
    if (!block) {
      throw this._undoConflict(`被修订的块 ${details.block_id} 已不存在（可能被用户删除）；未执行撤销。`, 'block_missing')
    }
    if (block.markdown !== details.new_markdown || block.type !== details.block_type || block.subType !== details.block_subType) {
      throw this._undoConflict(`被修订的块 ${details.block_id} 在修订后又被用户修改；为避免覆盖新内容，未执行撤销。`, 'block_changed')
    }
    let attrs
    try { attrs = await this._stableAttrs(details.block_id, signal) } catch (error) {
      throw this._undoConflict(`无法读取被修订块的属性：${error.message}。未改动任何内容。`, 'block_unverifiable')
    }
    if (!sameStableAttrs(details.new_attrs, attrs)) {
      throw this._undoConflict(`被修订的块 ${details.block_id} 的标签或其他属性已被用户修改；为避免误操作，未执行撤销。`, 'block_changed')
    }
    try {
      await this.client.updateBlock({ id: details.block_id, dataType: 'markdown', data: details.old_markdown }, signal)
    } catch (error) {
      throw new NotesError('undo_failed', `恢复块 ${details.block_id} 的原文失败：${error.message}`, { reason: 'restore_failed' })
    }
    let restored = details.old_markdown
    try {
      const after = await this._childBlocks(card.id, signal)
      const restoredBlock = after.find((item) => item.id === details.block_id)
      if (restoredBlock) restored = restoredBlock.markdown
    } catch {
      // The kernel accepted the restore; read-back is informational.
    }
    const journalProblem = finish()
    const base = {
      undone: true,
      operation_id: latest.id,
      action: 'replace',
      card: publicEntryCard(card),
      block_id: details.block_id,
      restored_markdown: restored,
      summary: `已把《${card.title}》中的块 ${details.block_id} 恢复为修订前的原文；标签和属性未改动。`,
    }
    if (journalProblem) return { ok: false, partial: true, ...base, error: journalProblem }
    return { ok: true, ...base }
  }

  async checkConnection(options = {}) {
    const signal = options.signal
    const version = await this.client.version(signal)
    let defaultArea = null
    let defaultProblem = null
    const destination = readDefaultDestination(this.getConfig)
    if (!destination) {
      defaultProblem = {
        code: 'no_destination',
        message: '尚未设置默认存放区域；仍可在每次调用时用 destination 指定目标文档。',
      }
    } else {
      try {
        defaultArea = publicArea(await this.resolveArea(destination, { signal }))
      } catch (error) {
        if (error instanceof NotesError) defaultProblem = publicProblem(error)
        else throw error
      }
    }
    return { connected: true, version, default_area: defaultArea, default_problem: defaultProblem }
  }
}

const OUTPUT_SCHEMA = Object.freeze({ type: 'object', additionalProperties: true })
const renderJson = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]

const TAGS_SCHEMA = {
  type: 'array',
  maxItems: 5,
  items: { type: 'string' },
  description: '可选：思源原生文档标签，最多 5 个，每个不超过 32 个字符；只能使用插件配置词表中的标签（默认候选：摘录、想法、问题、行动、收件箱、待整理、已沉淀）。由你根据内容建议，或在用户指定时传入。',
}
const PROPERTIES_SCHEMA = {
  type: 'object',
  additionalProperties: { type: 'string' },
  description: '可选：文档自定义属性，最多 8 个字段；键可用词表字段 key 或中文名（默认：类型(type)、状态(status)、来源类型(source-type)、记录日期(recorded-date)、下次回顾(next-review)），值必须是词表允许的选项或有效 YYYY-MM-DD 日期。只写 custom-* 字段，不接受其他系统属性。',
}
const SOURCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { type: 'string', enum: ['对话', '网页', '书籍', '文件', '其他'], description: '来源类型。' },
    title: { type: 'string', description: '可选：来源标题。' },
    url: { type: 'string', description: '可选：来源链接，仅支持 http:// 或 https://。' },
    excerpt: { type: 'string', description: '可选：核实过的原文摘录，保留原文，最多 10000 个字符；不要放入你的改写或整段聊天日志。' },
    location: { type: 'string', description: '可选：来源位置，如页码、章节或时间戳。' },
    session_id: { type: 'string', description: '可选：可靠的当前 DSH 会话 ID；仅在确有可靠会话 ID 时传入，不要编造，也不要生成跳转链接。' },
  },
  required: ['type'],
  description: '可选：结构化来源证据。记录时间由插件生成并写入正文的“来源”小节，不接收手填时间。未提供时不生成来源节。',
}
const CARD_DESTINATION_SCHEMA = {
  type: 'string',
  description: '可选：目标父文档的文档 ID、完整标题或以 / 开头的 hpath；省略则用插件设置的默认存放区域。不确定标题时先用 siyuan_notes_list_areas 查找，拿到 ID 后再传。',
}
const OUTPUT = { schema: OUTPUT_SCHEMA, render: renderJson }

/** Create the seven plain ToolDefinition objects registered with ctx.tools. */
export function createSiYuanNotesTools(notes) {
  return [
    {
      name: 'siyuan_notes_list_areas',
      description: '查找思源笔记里可以存放卡片的文档（即目标父文档，也称“存放区域”），返回文档 ID、标题、hpath 和所属笔记本。用户说“放到某个文档下面”但你不确定准确标题时，先用它解析；也可以不带 query 浏览最近更新的文档。返回中的 default_area 是插件默认存放区域的解析结果，default_problem 表示默认区域为空或不可用。此工具只读，不会修改笔记。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '文档标题或 hpath 中的关键词；省略则列出最近更新的文档。' },
          limit: { type: 'integer', description: '最多返回多少个候选文档，默认 12，范围 1–30。' },
        },
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          return await notes.listAreas(args ?? {}, { signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_save_card',
      description: '把一段内容保存成思源卡片笔记：在目标文档下只新建子文档，不修改已有内容。只在用户明确要求把内容记入思源笔记时调用。destination 可传文档 ID、完整标题或 hpath；省略时使用插件设置的默认存放区域。可用 source 记录结构化来源证据，用 tags / properties 附加词表内的思源原生标签和文档自定义属性；题名会按插件配置的标题模板渲染（默认保持原标题）。目标文档下已有同名子文档时不会覆盖或重复创建，也不会自动改名。成功后返回新卡片的文档 ID、hpath、siyuan:// 链接以及实际应用的标签与属性。务必先检查返回的 ok：ok=false 时不得声称完整保存；若 created:true 且 partial:true，要如实告知卡片正文已创建，但标签/属性等步骤失败及已实际应用的部分。遇到 duplicate_title 时把已有文档信息告诉用户并询问是否换标题，不要自动改名重试；若超时或结果不确定，先用 siyuan_notes_list_areas 按标题核实，再决定是否重试。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '卡片原始标题；应用标题模板前最多 512 个字符的旧限制仍通过最终标题校验保证，不要包含换行。' },
          markdown: { type: 'string', description: '卡片的 Markdown 正文。把知识点整理成可独立阅读的内容，不要把整段聊天原样灌入。' },
          destination: CARD_DESTINATION_SCHEMA,
          tags: TAGS_SCHEMA,
          properties: PROPERTIES_SCHEMA,
          source: SOURCE_SCHEMA,
        },
        required: ['title', 'markdown'],
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          return await notes.createCard(args ?? {}, { signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_check',
      description: '检查思源连接与默认存放区域是否可用，返回思源版本以及默认区域的解析结果（default_area / default_problem）；返回 ok:false 表示检查调用本身失败。不写入任何笔记；用户问插件是否配置好，或保存卡片前需要确认连接时使用。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(_args, exec) {
        try {
          return { ok: true, ...(await notes.checkConnection({ signal: exec?.signal })) }
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_save_excerpt',
      description: '把一段核实过的原文摘录结构化保存为一张思源摘录卡片（每次调用只新建一张子文档）。只在用户明确要求保存摘录/剪藏时调用。excerpt 必须是原文，不得改写；AI 的简要理解或批注放在 annotation，正文会清楚分节：原文引用块 →「我的理解/批注」→「来源」。复用来源证据、词表标签属性、标题模板、默认存放区域、同名拒绝与即时防重逻辑。来源信息中不要自动塞入整段聊天或隐藏上下文；DSH 会话 ID 仅在可靠时传入，不编造跳转链接。成功后返回卡片、实际应用的标签/属性；ok:false 且 partial:true 时不得声称完整成功。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '摘录卡片的原始标题；最终标题按插件标题模板渲染并用于同名检查。' },
          excerpt: { type: 'string', description: '原文摘录，必须逐字保留原文，不要改写；最多 10000 个字符，会渲染为引用块。' },
          annotation: { type: 'string', description: '可选：你对原文的简要理解或批注，最多 20000 个字符；会与原文明确分节，不混入引用块。' },
          source: SOURCE_SCHEMA,
          destination: CARD_DESTINATION_SCHEMA,
          tags: TAGS_SCHEMA,
          properties: PROPERTIES_SCHEMA,
        },
        required: ['title', 'excerpt'],
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          return await notes.createExcerpt(args ?? {}, { signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_plan_update',
      description: '只读的 A4 修改预检，不写入任何笔记。用于给已有卡片追加内容或修订单个内容块。action="replace" 且不传 block_id 时，会读取卡片并返回直接内容块候选（block_id 与预览），请展示给用户由其确认；绝不按全文模糊搜索替换，也不默认整篇覆盖。传入完整参数后返回 plan_id 与 preview，写明将修改的文档、块 ID、原文和改后内容。必须先把 preview 原样展示给用户并得到明确确认，之后才能调用 siyuan_notes_apply_update。模板只用于新建卡片，本工具不会重命名已有卡片。',
      parameters: {
        type: 'object',
        properties: {
          card: { type: 'string', description: '要修改的已有卡片文档：优先用文档 ID；用完整标题时必须唯一，有歧义会返回候选而不猜。可先用 siyuan_notes_list_areas 找到文档 ID。' },
          action: { type: 'string', enum: ['append', 'replace'], description: 'append 在文档末尾追加；replace 只替换指定的单个直接子内容块。' },
          block_id: { type: 'string', description: '仅 replace 使用：用户确认过的单个内容块 ID。省略时只返回候选块，不生成修改计划。' },
          markdown: { type: 'string', description: '要追加的 Markdown，或替换目标块的新 Markdown；replace 的 markdown 应写成单个内容块（不要传整篇文档或多个并列块）；append 与生成 replace 预览时必填。' },
          heading: { type: 'string', description: '可选，仅 append：在追加内容前加一个三级小标题，如“补充 2026-12-28”；不会修改原标题。' },
        },
        required: ['card', 'action'],
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          return await notes.planUpdate(args ?? {}, { signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_apply_update',
      description: '执行由 siyuan_notes_plan_update 生成的追加或单块修订。写入工具：只有在你已把 preview（哪篇文档、哪个块、改成什么）展示给用户、并获得用户明确同意后，才可传 confirmed:true 调用；不得代替用户确认，也不要绕过预览直接调用。plan_id 只能使用一次且有有效期；写入前会再次检查目标文档与块是否仍与预览一致，若用户已改动就拒绝写入。成功后返回被修改文档、受影响块 ID、实际写入内容摘要和 operation_id，并保存足以撤销的旧状态。不会修改标题、标签或属性。',
      parameters: {
        type: 'object',
        properties: {
          plan_id: { type: 'string', description: '来自 siyuan_notes_plan_update 的 plan_id；一次性使用且会过期。' },
          confirmed: { type: 'boolean', description: '只有用户明确确认了预览后才传 true；否则写入会被拒绝。' },
        },
        required: ['plan_id', 'confirmed'],
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          return await notes.applyUpdate(args ?? {}, { signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
    {
      name: 'siyuan_notes_undo_last',
      description: '撤销本插件最近一次成功写入：新建卡片→只删除刚新建的文档；追加→只删除本次追加的块；修订→恢复被替换前的原文。只有用户明确说出“撤销刚才那张卡片/刚才的修改/撤销上一次写入”时才调用，绝不自动撤销。撤销前会核对当前文档/块及属性是否与写入后一致；若目标消失、被移动/重命名、被用户改动、已撤销过或记录不完整，会安全拒绝并说明原因，不误删新内容。本工具不会撤销或恢复标签/属性修改（唯一例外是删除整个新建卡片时会连同该卡片上的内容一起移除）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(_args, exec) {
        try {
          return await notes.undoLast({ signal: exec?.signal })
        } catch (error) {
          return errorResult(error)
        }
      },
    },
  ]
}
