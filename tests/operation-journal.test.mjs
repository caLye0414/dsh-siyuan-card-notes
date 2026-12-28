import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OperationJournal } from '../lib/operation-journal.js'
import { NotesError } from '../lib/notes-error.js'

function tempDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-journal-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return path.join(root, 'siyuan-card-notes')
}

function hasCode(code) {
  return (error) => {
    assert.ok(error instanceof NotesError, `expected NotesError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

test('journal is lazy, owner-only, survives a restart, and keeps sufficient old state', (t) => {
  const dataDir = tempDir(t)
  const journal = new OperationJournal({ dataDir })
  assert.deepEqual(journal.latest(), null)
  assert.equal(fs.existsSync(dataDir), false)

  const entry = {
    id: 'op_1', at: '2026-12-28T01:05:07.000Z', type: 'replace', status: 'applied',
    card: { id: '20260102000000-card001', title: '卡片', path: '/p/c.sy' },
    parent: { id: 'parent' },
    details: { block_id: '20260102000000-b000001', old_markdown: '旧原文', new_markdown: '新内容' },
  }
  journal.append(entry)
  assert.equal(fs.readFileSync(journal.filePath, 'utf8').includes('旧原文'), true)
  const reloaded = new OperationJournal({ dataDir })
  assert.deepEqual(reloaded.latest(), entry)
  assert.equal(reloaded.filePath, path.join(dataDir, 'operations.json'))
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(journal.filePath).mode & 0o777, 0o600)
  }
  assert.deepEqual(fs.readdirSync(dataDir), ['operations.json'])

  const updated = reloaded.update('op_1', {
    status: 'undone', undone_at: '2026-12-28T01:06:00.000Z', details: { removed_block_ids: ['b1'] },
  })
  assert.equal(updated.status, 'undone')
  assert.equal(updated.undone_at, '2026-12-28T01:06:00.000Z')
  assert.deepEqual(updated.details, {
    block_id: '20260102000000-b000001', old_markdown: '旧原文', new_markdown: '新内容', removed_block_ids: ['b1'],
  })
  assert.equal(reloaded.load().operations[0].details.old_markdown, '旧原文')
  assert.deepEqual(fs.readdirSync(dataDir), ['operations.json'])
})

test('journal updates are defensive copies and missing operations fail without touching disk', (t) => {
  const dataDir = tempDir(t)
  const journal = new OperationJournal({ dataDir })
  const entry = { id: 'op_a', type: 'create', status: 'applied', snapshot: { children: [{ id: 'b1' }] } }
  journal.append(entry)
  entry.snapshot.children.push({ id: 'tampered' })
  const loaded = journal.latest()
  assert.deepEqual(loaded.snapshot.children, [{ id: 'b1' }])
  loaded.snapshot.children.push({ id: 'tampered-2' })
  assert.deepEqual(journal.latest().snapshot.children, [{ id: 'b1' }])
  const before = fs.readFileSync(journal.filePath, 'utf8')
  assert.throws(() => journal.update('op_missing', { status: 'undone' }), hasCode('operation_not_found'))
  assert.equal(fs.readFileSync(journal.filePath, 'utf8'), before)
})

test('journal refuses corrupt files with journal_corrupt and never silently resets them', (t) => {
  const dataDir = tempDir(t)
  fs.mkdirSync(dataDir, { recursive: true })
  const journal = new OperationJournal({ dataDir })
  for (const text of ['{not json', '', 'null', '[]', '"text"', '{"version":2,"operations":[]}', '{"version":1,"operations":{}}']) {
    fs.writeFileSync(journal.filePath, text)
    assert.throws(() => journal.load(), hasCode('journal_corrupt'), text)
    assert.throws(() => journal.append({ id: 'x' }), hasCode('journal_corrupt'), text)
    assert.equal(fs.readFileSync(journal.filePath, 'utf8'), text, 'corrupt content must stay intact for inspection')
  }
})

test('journal keeps only the most recent 50 operations and reports unwritable storage', (t) => {
  const dataDir = tempDir(t)
  const journal = new OperationJournal({ dataDir })
  for (let index = 0; index < 52; index += 1) {
    journal.append({ id: `op_${index}`, type: 'create', status: 'applied', index })
  }
  const state = journal.load()
  assert.equal(state.operations.length, 50)
  assert.equal(state.operations[0].id, 'op_2')
  assert.equal(journal.latest().id, 'op_51')

  // A file where the data directory should be makes persistence fail truthfully.
  const root = path.dirname(dataDir)
  const filePath = path.join(root, 'not-a-dir')
  fs.writeFileSync(filePath, 'x')
  const broken = new OperationJournal({ dataDir: filePath })
  assert.throws(() => broken.append({ id: 'op' }), hasCode('journal_unavailable'))
  const missingParent = new OperationJournal({ dataDir: path.join(filePath, 'nested') })
  assert.throws(() => missingParent.load(), hasCode('journal_unavailable'))
})
