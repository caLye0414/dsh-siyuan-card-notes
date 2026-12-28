/**
 * Owner-only, on-disk journal of successful card writes. It stores enough old
 * state to undo the most recent create, append, or single-block revision.
 */
import fs from 'node:fs'
import path from 'node:path'
import { NotesError } from './notes-error.js'

const JOURNAL_VERSION = 1
const MAX_OPERATIONS = 50

function emptyJournal() {
  return { version: JOURNAL_VERSION, operations: [] }
}

/** Persistent write log in the plugin's local data directory. */
export class OperationJournal {
  constructor(options = {}) {
    if (typeof options.dataDir !== 'string' || !options.dataDir) {
      throw new TypeError('OperationJournal requires dataDir')
    }
    this.dataDir = options.dataDir
    this.filePath = path.join(options.dataDir, 'operations.json')
  }

  load() {
    let raw
    try {
      raw = fs.readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return emptyJournal()
      throw new NotesError('journal_unavailable', `无法读取本机写入记录：${error.message}`)
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new NotesError('journal_corrupt', `本机写入记录不是有效 JSON：${this.filePath}`)
    }
    if (
      !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.version !== JOURNAL_VERSION || !Array.isArray(parsed.operations)
    ) {
      throw new NotesError('journal_corrupt', `本机写入记录格式不正确：${this.filePath}`)
    }
    return structuredClone(parsed)
  }

  latest() {
    const journal = this.load()
    return journal.operations.length > 0 ? journal.operations.at(-1) : null
  }

  append(entry) {
    const journal = this.load()
    journal.operations.push(structuredClone(entry))
    if (journal.operations.length > MAX_OPERATIONS) {
      journal.operations = journal.operations.slice(-MAX_OPERATIONS)
    }
    this._write(journal)
    return structuredClone(entry)
  }

  update(id, patch) {
    const journal = this.load()
    const index = journal.operations.findIndex((entry) => entry && entry.id === id)
    if (index < 0) throw new NotesError('operation_not_found', `找不到操作记录 ${id}，无法更新撤销状态。`)
    const current = journal.operations[index]
    const next = { ...current, ...structuredClone(patch) }
    if (current.details && patch && patch.details && typeof patch.details === 'object') {
      next.details = { ...current.details, ...structuredClone(patch.details) }
    }
    journal.operations[index] = next
    this._write(journal)
    return structuredClone(next)
  }

  _write(journal) {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
      try { fs.chmodSync(this.dataDir, 0o700) } catch {}
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(journal, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
        fs.renameSync(tmp, this.filePath)
        try { fs.chmodSync(this.filePath, 0o600) } catch {}
      } catch (error) {
        try { fs.rmSync(tmp, { force: true }) } catch {}
        throw error
      }
    } catch (error) {
      if (error instanceof NotesError) throw error
      throw new NotesError('journal_unavailable', `无法保存本机写入记录：${error.message}`)
    }
  }
}
