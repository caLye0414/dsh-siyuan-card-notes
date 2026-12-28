/**
 * In-memory stand-in for the parts of SiYuan used by SiYuanNotes.
 *
 * It interprets the small, fixed family of SQL statements that
 * lib/siyuan-notes.js emits. Any other statement is a test bug and throws.
 * Nothing here talks to a real SiYuan instance.
 */
import { SiYuanError } from '../../lib/siyuan-client.js'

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

const BLOCK_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

function splitFakeMarkdown(markdown) {
  const text = String(markdown).replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const blocks = []
  let current = []
  let fence = null
  const flush = () => {
    const chunk = current.join('\n').trim()
    if (chunk) blocks.push({ type: 'NodeParagraph', subType: '', markdown: chunk })
    current = []
  }
  for (const line of text.split('\n')) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line)
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0]
      else if (fence === fenceMatch[1][0]) fence = null
      current.push(line)
      continue
    }
    if (!fence && line.trim() === '') {
      flush()
      continue
    }
    if (!fence) {
      const heading = /^(#{1,6})\s+/.exec(line)
      if (heading) {
        flush()
        blocks.push({ type: 'NodeHeading', subType: `h${heading[1].length}`, markdown: line.trim() })
        continue
      }
      if (/^>\s?/.test(line)) {
        if (current.length > 0 && !current.every((item) => /^>\s?/.test(item))) flush()
        current.push(line)
        continue
      }
      if (current.length > 0 && current.every((item) => /^>\s?/.test(item))) flush()
    }
    current.push(line)
  }
  flush()
  return blocks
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
    this.blocks = new Map()
    this.attrs = new Map()
    this._blockCounter = 0
    for (const [id, value] of Object.entries(options.attrs ?? {})) this.attrs.set(id, clone(value))
    for (const [id, list] of Object.entries(options.blocks ?? {})) {
      this.blocks.set(id, list.map((item) => this._seedBlock(item)))
    }
    this.fail = { ...(options.fail ?? {}) }
    this.calls = {
      lsNotebooks: [],
      querySql: [],
      listDocsByPath: [],
      createDocByParent: [],
      version: [],
      getBlockAttrs: [],
      setBlockAttrs: [],
      getBlockInfo: [],
      getHPathById: [],
      getChildBlocks: [],
      appendBlock: [],
      updateBlock: [],
      deleteBlock: [],
      removeDocById: [],
    }
  }

  _nextBlockId() {
    this._blockCounter += 1
    let value = this._blockCounter
    let suffix = ''
    for (let index = 0; index < 7; index += 1) {
      suffix = BLOCK_ID_ALPHABET[value % 36] + suffix
      value = Math.floor(value / 36)
    }
    return `20260102000000-${suffix}`
  }

  _seedBlock(item) {
    if (typeof item === 'string') {
      const parsed = splitFakeMarkdown(item)[0] ?? { type: 'NodeParagraph', subType: '', markdown: item }
      return { id: this._nextBlockId(), type: parsed.type, subType: parsed.subType, markdown: parsed.markdown }
    }
    return {
      id: item.id ?? this._nextBlockId(),
      type: item.type ?? 'NodeParagraph',
      subType: item.subType ?? item.sub_type ?? '',
      markdown: item.markdown ?? item.content ?? '',
    }
  }

  _apiError(endpoint, message) {
    return new SiYuanError(message, {
      code: 'api_error',
      endpoint,
      apiCode: -1,
      data: { reason: 'notFound' },
    })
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

  _docFromChildren(id) {
    for (const [key, files] of this.children.entries()) {
      const found = files.find((file) => file.id === id)
      if (!found) continue
      const separator = key.indexOf('|')
      return {
        id,
        title: found.name ?? found.title ?? '',
        notebook_id: key.slice(0, separator),
        path: found.path ?? `/${id}.sy`,
        parentPath: key.slice(separator + 1),
      }
    }
    return null
  }

  _docInfo(id) {
    const child = this._docFromChildren(id)
    if (child) return { id, title: child.title, box: child.notebook_id, path: child.path }
    const row = this.rows.find((item) => item.id === id)
    if (row) return { id, title: row.content, box: row.box, path: row.path }
    return null
  }

  _findBlock(id) {
    for (const [docId, list] of this.blocks.entries()) {
      const index = list.findIndex((block) => block.id === id)
      if (index >= 0) return { docId, index, block: list[index] }
    }
    return null
  }

  _knownTarget(id) {
    return this._docInfo(id) !== null || this._findBlock(id) !== null || this.blocks.has(id)
  }

  addDoc(options) {
    const notebookId = options.notebook_id ?? NOTEBOOK.id
    const parentPath = options.parent_path ?? null
    const path = options.path ?? (parentPath ? `${parentPath.replace(/\.sy$/, '')}/${options.id}.sy` : `/${options.id}.sy`)
    if (!this.rows.some((row) => row.id === options.id)) {
      this.rows.push({
        id: options.id,
        box: notebookId,
        path,
        hpath: options.hpath ?? `/${options.title}`,
        content: options.title,
        updated: options.updated ?? 100,
      })
    }
    if (parentPath) {
      this.addChild(notebookId, parentPath, { id: options.id, name: options.title, path })
    }
    this.blocks.set(
      options.id,
      (options.blocks ?? []).flatMap((item) => {
        if (typeof item !== 'string') return [this._seedBlock(item)]
        return splitFakeMarkdown(item).map((parsed) => ({ id: this._nextBlockId(), ...parsed }))
      }),
    )
    return this.blocks.get(options.id)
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
    this.blocks.set(
      payload.id,
      splitFakeMarkdown(payload.markdown).map((parsed) => ({ id: this._nextBlockId(), ...parsed })),
    )
    if (Object.hasOwn(script, 'result')) return clone(script.result)
    return { id: payload.id }
  }

  async getBlockAttrs(id, signal) {
    this.calls.getBlockAttrs.push(id)
    this._maybeFail('getBlockAttrs', id, signal)
    return clone(this.attrs.get(id) ?? {})
  }

  async setBlockAttrs(id, attrs, signal) {
    this.calls.setBlockAttrs.push({ id, attrs: clone(attrs) })
    this._maybeFail('setBlockAttrs', id, clone(attrs), signal)
    if (!this._knownTarget(id)) throw this._apiError('/api/attr/setBlockAttrs', `block not found: ${id}`)
    const current = { ...(this.attrs.get(id) ?? {}) }
    for (const [rawKey, rawValue] of Object.entries(attrs)) {
      const key = rawKey.toLowerCase()
      let value = String(rawValue ?? '').trim()
      if (key === 'tags') {
        const tags = [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))]
        value = tags.join(',')
      }
      if (!value) delete current[key]
      else current[key] = value
    }
    this.attrs.set(id, current)
    return null
  }

  async getBlockInfo(id, signal) {
    this.calls.getBlockInfo.push(id)
    this._maybeFail('getBlockInfo', id, signal)
    const info = this._docInfo(id)
    if (!info) return null
    return { rootID: id, rootTitle: info.title, box: info.box, path: info.path, rootChildID: id }
  }

  async getHPathById(id, signal) {
    this.calls.getHPathById.push(id)
    this._maybeFail('getHPathById', id, signal)
    const info = this._docInfo(id)
    if (!info) return ''
    const row = this.rows.find((item) => item.id === id)
    if (row?.hpath) return row.hpath
    const child = this._docFromChildren(id)
    if (child) {
      const parent = this.rows.find((item) => item.path === child.parentPath)
      if (parent?.hpath) return `${parent.hpath}/${info.title}`
    }
    return `/${info.title}`
  }

  async getChildBlocks(id, signal) {
    this.calls.getChildBlocks.push(id)
    this._maybeFail('getChildBlocks', id, signal)
    return clone(this.blocks.get(id) ?? [])
  }

  async appendBlock(payload, signal) {
    this.calls.appendBlock.push(clone(payload))
    this._maybeFail('appendBlock', clone(payload), signal)
    const info = this._docInfo(payload.parentID)
    if (!info) throw this._apiError('/api/block/appendBlock', `parent not found: ${payload.parentID}`)
    const existing = this.blocks.get(payload.parentID) ?? []
    const added = splitFakeMarkdown(payload.data).map((parsed) => ({ id: this._nextBlockId(), ...parsed }))
    this.blocks.set(payload.parentID, [...existing, ...added])
    return [{ doOperations: added.map((block) => ({ action: 'insert', id: block.id })) }]
  }

  async updateBlock(payload, signal) {
    this.calls.updateBlock.push(clone(payload))
    this._maybeFail('updateBlock', clone(payload), signal)
    const found = this._findBlock(payload.id)
    if (!found) throw this._apiError('/api/block/updateBlock', `block not found: ${payload.id}`)
    const parsed = splitFakeMarkdown(payload.data)[0]
    if (!parsed) throw this._apiError('/api/block/updateBlock', 'empty block data')
    found.block.markdown = parsed.markdown
    found.block.type = parsed.type
    found.block.subType = parsed.subType
    return [{ doOperations: [{ action: 'update', id: found.block.id }] }]
  }

  async deleteBlock(id, signal) {
    this.calls.deleteBlock.push(id)
    this._maybeFail('deleteBlock', id, signal)
    const found = this._findBlock(id)
    if (!found) throw this._apiError('/api/block/deleteBlock', `block not found: ${id}`)
    this.blocks.get(found.docId).splice(found.index, 1)
    this.attrs.delete(id)
    return [{ doOperations: [{ action: 'delete', id }] }]
  }

  async removeDocById(id, signal) {
    this.calls.removeDocById.push(id)
    this._maybeFail('removeDocById', id, signal)
    let removed = false
    for (const [key, files] of this.children.entries()) {
      const index = files.findIndex((file) => file.id === id)
      if (index >= 0) {
        files.splice(index, 1)
        removed = true
        this.children.set(key, files)
      }
    }
    if (!removed) throw this._apiError('/api/filetree/removeDocByID', `document not found: ${id}`)
    this.blocks.delete(id)
    this.attrs.delete(id)
    return null
  }
}

export function createFakeSiYuan(options = {}) {
  return new FakeSiYuanClient(options)
}
