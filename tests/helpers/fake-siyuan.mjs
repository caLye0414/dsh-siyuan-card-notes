/**
 * In-memory stand-in for the parts of SiYuan used by SiYuanNotes.
 *
 * It interprets the small, fixed family of SQL statements that
 * lib/siyuan-notes.js emits. Any other statement is a test bug and throws.
 * Nothing here talks to a real SiYuan instance.
 */

/** Valid-looking SiYuan document IDs used across the test suite. */
export const IDS = Object.freeze({
  parent: '20260101000000-parent1',
  parent2: '20260101000001-parent2',
  existing: '20260101000002-child01',
  other: '20260101000003-other01',
  ambigA: '20260101000004-ambig01',
  ambigB: '20260101000005-ambig02',
  card: '20260102000000-card001',
  card2: '20260102000001-card002',
  card3: '20260102000002-card003',
})

export const NOTEBOOK = Object.freeze({ id: 'nb-open', name: '知识库', closed: false })
export const CLOSED_NOTEBOOK = Object.freeze({ id: 'nb-closed', name: '归档', closed: true })
export const OTHER_NOTEBOOK = Object.freeze({ id: 'nb-other', name: '其他', closed: false })

export function makeNotebook(id, name, closed = false) {
  return { id, name, closed }
}

export function makeRow(overrides = {}) {
  const id = overrides.id ?? IDS.parent
  return {
    id,
    box: NOTEBOOK.id,
    path: `/${id}.sy`,
    hpath: '/收集箱',
    content: '收集箱',
    updated: 100,
    ...overrides,
  }
}

export function makeChild(overrides = {}) {
  const id = overrides.id ?? IDS.existing
  const name = overrides.name ?? '已有卡片'
  return { id, name, path: `/${id}.sy`, ...overrides }
}

export function childKey(notebookId, parentPath) {
  return `${notebookId}|${parentPath}`
}

const SQL_STRING = /'(?:[^']|'')*'/g
const unquote = (literal) => literal.slice(1, -1).replaceAll("''", "'")
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const clone = (value) => structuredClone(value)

/** Translate a SQL LIKE pattern with ESCAPE '\\' into an anchored RegExp. */
function likeRegExp(pattern) {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '\\') {
      index += 1
      source += escapeRegExp(pattern[index] ?? '\\')
    } else if (character === '%') {
      source += '.*'
    } else if (character === '_') {
      source += '.'
    } else {
      source += escapeRegExp(character)
    }
  }
  // SQLite LIKE is case-insensitive for ASCII and our fake matches case-insensitively.
  return new RegExp(`${source}$`, 'isu')
}

const SELECT = 'SELECT id, box, path, hpath, content, updated FROM blocks'
const ID_QUERY = new RegExp(`^${SELECT} WHERE type = 'd' AND id = ('(?:[^']|'')*') LIMIT \\d+$`)
const FIELD_QUERY = new RegExp(
  `^${SELECT} WHERE type = 'd' AND (content|hpath) = ('(?:[^']|'')*') ORDER BY updated DESC LIMIT \\d+$`,
)
const SEARCH_QUERY = new RegExp(
  `^${SELECT} WHERE type = 'd' AND box IN \\((.*)\\) AND \\(content LIKE ('(?:[^']|'')*') ESCAPE '\\\\' OR hpath LIKE ('(?:[^']|'')*') ESCAPE '\\\\'\\) ORDER BY updated DESC LIMIT \\d+$`,
)
const LIST_QUERY = new RegExp(
  `^${SELECT} WHERE type = 'd' AND box IN \\((.*)\\) ORDER BY updated DESC LIMIT (\\d+)$`,
)

function quotedValues(text) {
  return [...text.matchAll(SQL_STRING)].map((match) => unquote(match[0]))
}

function publicRow(row) {
  return {
    id: row.id,
    box: row.box,
    path: row.path,
    hpath: row.hpath,
    content: row.content,
    updated: row.updated,
  }
}

export class FakeSiYuanClient {
  constructor(options = {}) {
    this.notebooks = clone(options.notebooks ?? [NOTEBOOK])
    this.rows = clone(options.rows ?? [])
    this.children = new Map(
      Object.entries(options.children ?? {}).map(([key, files]) => [key, clone(files)]),
    )
    this.versionString = options.version ?? '3.9.1'
    this.createResponses = options.createResponses
    this.createHook = options.createHook
    this.fail = { ...(options.fail ?? {}) }
    this.calls = {
      lsNotebooks: [],
      querySql: [],
      listDocsByPath: [],
      createDocByParent: [],
      version: [],
    }
  }

  _maybeFail(name, ...args) {
    const configured = this.fail[name]
    if (!configured) return
    if (Array.isArray(configured)) {
      const next = configured.length > 0 ? configured.shift() : undefined
      if (next) throw next
      return
    }
    if (typeof configured === 'function') {
      const error = configured(...args)
      if (error) throw error
      return
    }
    throw configured
  }

  /* ------------------------------ fake kernel ------------------------------ */

  _ordered(rows) {
    return rows
      .map((row, index) => ({ row, index }))
      .sort((left, right) => (right.row.updated - left.row.updated) || (left.index - right.index))
      .map(({ row }) => publicRow(row))
  }

  _runSql(stmt) {
    let match = ID_QUERY.exec(stmt)
    if (match) {
      const id = unquote(match[1])
      return this._ordered(this.rows.filter((row) => row.id === id))
    }
    match = FIELD_QUERY.exec(stmt)
    if (match) {
      const field = match[1]
      const value = unquote(match[2])
      return this._ordered(this.rows.filter((row) => row[field] === value))
    }
    match = SEARCH_QUERY.exec(stmt)
    if (match) {
      const boxes = new Set(quotedValues(match[1]))
      const contentPattern = likeRegExp(unquote(match[2]))
      const hpathPattern = likeRegExp(unquote(match[3]))
      return this._ordered(this.rows.filter((row) => boxes.has(row.box)
        && (contentPattern.test(row.content ?? '') || hpathPattern.test(row.hpath ?? ''))))
    }
    match = LIST_QUERY.exec(stmt)
    if (match) {
      const boxes = new Set(quotedValues(match[1]))
      const limit = Number(match[2])
      return this._ordered(this.rows.filter((row) => boxes.has(row.box))).slice(0, limit)
    }
    throw new Error(`FakeSiYuan: unrecognized SQL statement: ${stmt}`)
  }

  addChild(notebookId, parentPath, child) {
    const key = childKey(notebookId, parentPath)
    const files = this.children.get(key) ?? []
    files.push(clone(child))
    this.children.set(key, files)
  }

  childrenOf(notebookId, parentPath) {
    return clone(this.children.get(childKey(notebookId, parentPath)) ?? [])
  }

  /* ---------------------- surface used by SiYuanNotes ---------------------- */

  async lsNotebooks(signal) {
    this.calls.lsNotebooks.push(signal)
    this._maybeFail('lsNotebooks', signal)
    return clone(this.notebooks)
  }

  async version(signal) {
    this.calls.version.push(signal)
    this._maybeFail('version', signal)
    return this.versionString
  }

  async querySql(stmt, signal) {
    this.calls.querySql.push(stmt)
    this._maybeFail('querySql', stmt, signal)
    return this._runSql(stmt)
  }

  async listDocsByPath(notebook, path, signal) {
    this.calls.listDocsByPath.push({ notebook, path })
    this._maybeFail('listDocsByPath', notebook, path, signal)
    return this.childrenOf(notebook, path)
  }

  async createDocByParent(payload, signal) {
    this.calls.createDocByParent.push(clone(payload))
    const index = this.calls.createDocByParent.length - 1
    if (this.createHook) await this.createHook({ index, payload: clone(payload), fake: this, signal })
    this._maybeFail('createDocByParent', payload, signal)
    const script = typeof this.createResponses === 'function'
      ? (this.createResponses(index, payload) ?? {})
      : (this.createResponses?.[index] ?? this.createResponses?.at(-1) ?? {})
    if (script.throws) throw script.throws

    // A successful create is immediately visible to listDocsByPath (not to SQL).
    const parent = this.rows.find((row) => row.id === payload.parentID)
    if (parent) {
      this.addChild(payload.notebook, parent.path, {
        id: payload.id,
        name: payload.title.text,
        path: `${parent.path.replace(/\.sy$/, '')}/${payload.id}.sy`,
      })
    }
    if (Object.hasOwn(script, 'result')) return clone(script.result)
    return { id: payload.id }
  }
}

export function createFakeSiYuan(options = {}) {
  return new FakeSiYuanClient(options)
}
