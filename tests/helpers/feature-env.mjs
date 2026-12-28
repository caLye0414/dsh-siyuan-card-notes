import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OperationJournal } from '../../lib/operation-journal.js'
import { SiYuanNotes } from '../../lib/siyuan-notes.js'
import { FakeSiYuanClient, IDS, NOTEBOOK, makeRow } from './fake-siyuan.mjs'

export const BASE_URL = 'http://127.0.0.1:6806'
export const PARENT_PATH = `/${IDS.parent}.sy`
export const FIXED_NOW = new Date(2026, 11, 28, 9, 5, 7)

export function parentRow(overrides = {}) {
  return makeRow({
    id: IDS.parent, box: NOTEBOOK.id, path: PARENT_PATH, hpath: '/收集箱', content: '收集箱', updated: 100,
    ...overrides,
  })
}

export function setupFeatureEnv(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-feature-test-'))
  const dataDir = path.join(root, 'siyuan-card-notes')
  const journal = new OperationJournal({ dataDir })
  const fake = new FakeSiYuanClient({
    notebooks: [NOTEBOOK],
    rows: [parentRow()],
    ...(options.fake ?? {}),
  })
  const clock = { now: new Date((options.now ?? FIXED_NOW).getTime()) }
  const ids = [...(options.generateIds ?? [IDS.card, IDS.card2, IDS.card3])]
  let opCounter = 0
  let planCounter = 0
  const config = {
    baseUrl: BASE_URL,
    apiToken: '',
    defaultDestination: IDS.parent,
    ...(options.config ?? {}),
  }
  const notes = new SiYuanNotes({
    client: fake,
    getConfig: () => structuredClone(config),
    journal: options.noJournal ? undefined : journal,
    now: () => new Date(clock.now.getTime()),
    generateId: () => ids.shift() ?? `exhausted-${ids.length}`,
    generateOperationId: () => `op-test-${++opCounter}`,
    generatePlanId: () => `plan-test-${++planCounter}`,
  })
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return {
    root,
    dataDir,
    journal,
    fake,
    notes,
    config,
    clock,
    dataFile: journal.filePath,
  }
}
