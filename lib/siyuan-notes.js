/**
 * Card-note behavior on top of the SiYuan kernel.
 *
 * A "card" is a new child document below an existing destination document.
 * The plugin never edits, moves, or deletes an existing note.
 */
import { randomInt } from 'node:crypto'

// Kept local to this module so the Host entry needs no DSH package imports.
export class NotesError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'NotesError'
    this.code = code
    this.details = details
  }
}

const DOC_ID_RE = /^\d{14}-[0-9a-zA-Z]{7}$/
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const MAX_TITLE_CODE_POINTS = 512
const MAX_MARKDOWN_CODE_POINTS = 200000
const MAX_QUERY_CODE_POINTS = 200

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
  for (const key of ['candidates', 'existing', 'destination', 'reason']) {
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

export class SiYuanNotes {
  constructor(options) {
    this.client = options.client
    this.getConfig = options.getConfig
    this.generateId = options.generateId ?? generateNodeId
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
    if (typeof args.title !== 'string') throw new NotesError('invalid_title', '卡片标题必须是文本。')
    const title = args.title.trim()
    if (!title) throw new NotesError('invalid_title', '卡片标题不能为空。')
    if ([...title].length > MAX_TITLE_CODE_POINTS) {
      throw new NotesError('invalid_title', `卡片标题不能超过 ${MAX_TITLE_CODE_POINTS} 个字符。`)
    }
    if (/[\u0000-\u001f\u007f]/.test(title)) {
      throw new NotesError('invalid_title', '卡片标题不能包含换行或其他控制字符。')
    }
    if (title === '.' || title === '..') throw new NotesError('invalid_title', '卡片标题不能是 . 或 ..。')

    if (typeof args.markdown !== 'string' || args.markdown.trim().length === 0) {
      throw new NotesError('empty_markdown', '卡片正文不能为空，请先把要保存的知识点整理成 Markdown。')
    }
    if ([...args.markdown].length > MAX_MARKDOWN_CODE_POINTS) {
      throw new NotesError('markdown_too_long', `卡片正文不能超过 ${MAX_MARKDOWN_CODE_POINTS} 个字符。`)
    }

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
          markdown: args.markdown,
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
              const now = await this._directChildren(area, signal)
              duplicate = now.find((child) => child.title === title)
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
    return {
      ok: true,
      created: true,
      card: {
        id: resultId,
        title: typeof document.title === 'object' && document.title && typeof document.title.text === 'string'
          ? document.title.text : title,
        hpath,
        notebook: area.notebook,
        notebook_id: area.notebook_id,
        uri: `siyuan://blocks/${resultId}`,
      },
      parent: publicArea(area),
      destination_source: destinationSource,
    }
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

/** Create the three plain ToolDefinition objects registered with ctx.tools. */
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
      output: { schema: OUTPUT_SCHEMA, render: renderJson },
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
      description: '把一段内容保存成思源卡片笔记：在目标文档下新建一篇子文档。只在用户明确要求把内容记入思源笔记时调用。destination 可传文档 ID、完整标题或 hpath；省略时使用插件设置的默认存放区域。目标文档下已有同名子文档时不会覆盖或重复创建。成功后返回新卡片的文档 ID、hpath 和 siyuan:// 链接。务必先检查返回的 ok：ok=false 时不得声称已保存，应按 error.code、error.message 和 candidates/existing 如实处理。遇到 duplicate_title 时把已有文档信息告诉用户并询问是否换标题，不要自动改名重试；若超时或结果不确定，先用 siyuan_notes_list_areas 按标题核实，再决定是否重试。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '卡片标题，将成为子文档标题；最多 512 个字符，不能包含换行。' },
          markdown: { type: 'string', description: '卡片的 Markdown 正文。把知识点整理成可独立阅读的内容，不要把整段聊天原样灌入。' },
          destination: { type: 'string', description: '可选：目标文档的 ID、完整标题或以 / 开头的 hpath；省略则用插件设置的默认存放区域。不确定标题时先用 siyuan_notes_list_areas 查找，拿到 ID 后再传。' },
        },
        required: ['title', 'markdown'],
        additionalProperties: false,
      },
      output: { schema: OUTPUT_SCHEMA, render: renderJson },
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
      output: { schema: OUTPUT_SCHEMA, render: renderJson },
      async execute(_args, exec) {
        try {
          return { ok: true, ...(await notes.checkConnection({ signal: exec?.signal })) }
        } catch (error) {
          return errorResult(error)
        }
      },
    },
  ]
}
