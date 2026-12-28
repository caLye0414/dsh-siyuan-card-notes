import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OperationJournal } from '../lib/operation-journal.js'
import { NotesError, SiYuanNotes } from '../lib/siyuan-notes.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import { IDS, NOTEBOOK, childKey } from './helpers/fake-siyuan.mjs'
import { PARENT_PATH, setupFeatureEnv } from './helpers/feature-env.mjs'

async function captureError(promise, code) {
  let caught
  try { await promise } catch (error) { caught = error }
  assert.ok(caught instanceof NotesError, `expected NotesError(${code}), got ${caught}`)
  assert.equal(caught.code, code)
  return caught
}

async function createReadyCard(env, overrides = {}) {
  const result = await env.notes.createCard({
    title: '卡片', markdown: '第一段\n\n第二段', ...overrides,
  })
  assert.equal(result.ok, true)
  return result
}

test('plan_update lists direct content block candidates without writing, and replace requires a confirmed block ID', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const callsBefore = {
    append: env.fake.calls.appendBlock.length,
    update: env.fake.calls.updateBlock.length,
    delete: env.fake.calls.deleteBlock.length,
  }
  const listing = await env.notes.planUpdate({ card: IDS.card, action: 'replace' })
  assert.equal(listing.ok, true)
  assert.equal(listing.needs_block_selection, true)
  assert.equal(listing.plan_id, undefined)
  assert.equal(listing.preview, undefined)
  assert.equal(listing.candidates.length, 2)
  assert.equal(listing.candidates[0].preview, '第一段')
  assert.equal(listing.candidates[1].preview, '第二段')
  assert.match(listing.candidates[0].block_id, /^\d{14}-[a-z0-9]{7}$/)
  const targetId = listing.candidates[1].block_id

  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: targetId }), 'empty_markdown')
  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: targetId, markdown: '第二段' }), 'no_change')
  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: IDS.card, markdown: '整篇覆盖' }), 'invalid_block_id')
  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: 'not-a-block', markdown: '新内容' }), 'invalid_block_id')
  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: '20260101000000-nosuch1', markdown: '新内容' }), 'block_not_found')
  await captureError(env.notes.planUpdate({ card: IDS.card, action: 'delete', markdown: '新内容' }), 'invalid_action')

  const preview = await env.notes.planUpdate({
    card: IDS.card, action: 'replace', block_id: targetId, markdown: '修订后的第二段',
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.plan_id, 'plan-test-1')
  assert.equal(preview.confirmation_required, true)
  assert.equal(preview.preview.action, 'replace')
  assert.equal(preview.preview.card.id, IDS.card)
  assert.equal(preview.preview.block_id, targetId)
  assert.equal(preview.preview.before, '第二段')
  assert.equal(preview.preview.after, '修订后的第二段')
  assert.match(preview.preview.summary, /卡片/)
  assert.deepEqual(
    [env.fake.calls.appendBlock.length, env.fake.calls.updateBlock.length, env.fake.calls.deleteBlock.length],
    [callsBefore.append, callsBefore.update, callsBefore.delete],
  )
  assert.equal(env.journal.latest().type, 'create')
})

test('replace preview is stale if the selected block or document changes before apply, and does not overwrite it', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const [first, second] = env.fake.blocks.get(IDS.card)
  const plan = await env.notes.planUpdate({
    card: IDS.card, action: 'replace', block_id: second.id, markdown: '计划中的新内容',
  })
  await env.fake.updateBlock({ id: second.id, data: '用户刚刚手动改成了别的' })
  const updateCalls = env.fake.calls.updateBlock.length
  const error = await captureError(env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true }), 'plan_stale')
  assert.equal(error.details.reason, 'block_changed')
  assert.equal(env.fake.calls.updateBlock.length, updateCalls)
  assert.equal(env.fake.blocks.get(IDS.card)[1].markdown, '用户刚刚手动改成了别的')
  assert.equal(env.fake.blocks.get(IDS.card)[0].markdown, first.markdown)
  assert.equal(env.journal.latest().type, 'create')
})

test('apply_update requires explicit confirmation, consumes plans once, and rejects expired plans', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const plan = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '补充内容' })
  await captureError(env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: false }), 'confirmation_required')
  await captureError(env.notes.applyUpdate({ plan_id: plan.plan_id }), 'confirmation_required')
  assert.equal(env.fake.calls.appendBlock.length, 0)
  const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
  assert.equal(applied.ok, true)
  await captureError(env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true }), 'plan_not_found')
  assert.equal(env.fake.calls.appendBlock.length, 1)

  const expiring = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '会过期的内容' })
  env.clock.now = new Date(env.clock.now.getTime() + 16 * 60 * 1000)
  await captureError(env.notes.applyUpdate({ plan_id: expiring.plan_id, confirmed: true }), 'plan_expired')
  assert.equal(env.fake.calls.appendBlock.length, 1)
  await captureError(env.notes.applyUpdate({ plan_id: expiring.plan_id, confirmed: true }), 'plan_not_found')
  await captureError(env.notes.applyUpdate({ plan_id: 'plan_missing', confirmed: true }), 'plan_not_found')
})

test('append preview shows a heading and apply adds blocks at the end; undo removes only those appended blocks', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const original = structuredClone(env.fake.blocks.get(IDS.card))
  const plan = await env.notes.planUpdate({
    card: IDS.card, action: 'append', markdown: '补充第一段\n\n补充第二段', heading: '补充 2026-12-28',
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.preview.action, 'append')
  assert.equal(plan.preview.card.id, IDS.card)
  assert.equal(plan.preview.markdown, '### 补充 2026-12-28\n\n补充第一段\n\n补充第二段')
  assert.equal(env.fake.calls.appendBlock.length, 0)
  assert.equal(env.journal.latest().type, 'create')

  const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
  assert.equal(applied.ok, true)
  assert.equal(applied.updated, true)
  assert.equal(applied.action, 'append')
  assert.equal(applied.card.id, IDS.card)
  assert.equal(applied.block_ids.length, 3)
  assert.equal(applied.blocks[0].markdown, '### 补充 2026-12-28')
  assert.equal(applied.blocks[1].markdown, '补充第一段')
  assert.equal(applied.blocks[2].markdown, '补充第二段')
  assert.equal(applied.operation_id, 'op-test-2')
  assert.match(applied.summary, /追加 3 个内容块/)
  assert.deepEqual(env.fake.calls.appendBlock, [{
    parentID: IDS.card, dataType: 'markdown', data: '### 补充 2026-12-28\n\n补充第一段\n\n补充第二段',
  }])
  assert.deepEqual(env.fake.blocks.get(IDS.card).slice(0, original.length), original)
  assert.equal(env.fake.blocks.get(IDS.card).length, original.length + 3)
  assert.equal(env.journal.latest().type, 'append')
  assert.deepEqual(env.journal.latest().details.appended_blocks.map((block) => block.id), applied.block_ids)
  assert.equal(env.journal.latest().details.appended_blocks[0].attrs !== undefined, true)

  const undone = await env.notes.undoLast()
  assert.equal(undone.ok, true)
  assert.equal(undone.undone, true)
  assert.equal(undone.action, 'append')
  assert.equal(undone.operation_id, 'op-test-2')
  assert.deepEqual(undone.removed_block_ids, applied.block_ids)
  assert.deepEqual(env.fake.blocks.get(IDS.card), original)
  assert.equal(env.fake.calls.deleteBlock.length, 3)
  assert.equal(env.journal.latest().status, 'undone')
  await captureError(env.notes.undoLast(), 'already_undone')
  assert.equal(env.fake.calls.deleteBlock.length, 3, 'a repeat undo must not delete anything or undo an older write')
  assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === IDS.card), true)
})

test('append undo preserves blocks added by the user after the append while still deleting only our unchanged blocks', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const plan = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '插件追加块' })
  const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
  await env.fake.appendBlock({ parentID: IDS.card, dataType: 'markdown', data: '用户后加的新内容' })
  const userBlock = env.fake.blocks.get(IDS.card).at(-1)
  const undone = await env.notes.undoLast()
  assert.equal(undone.ok, true)
  assert.deepEqual(env.fake.blocks.get(IDS.card).map((block) => block.markdown), ['第一段', '第二段', '用户后加的新内容'])
  assert.equal(env.fake.blocks.get(IDS.card).some((block) => block.id === applied.block_ids[0]), false)
  assert.equal(env.fake.blocks.get(IDS.card).some((block) => block.id === userBlock.id), true)
})

test('append undo refuses when an appended block was edited, removed, or had its attributes changed', async (t) => {
  for (const kind of ['edited', 'removed', 'attrs']) {
    const env = setupFeatureEnv(t)
    await createReadyCard(env)
    const plan = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '追加一\n\n追加二' })
    const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
    const appendedId = applied.block_ids[1]
    if (kind === 'edited') await env.fake.updateBlock({ id: appendedId, data: '用户改写过的块' })
    if (kind === 'removed') await env.fake.deleteBlock(appendedId)
    if (kind === 'attrs') await env.fake.setBlockAttrs(appendedId, { 'custom-note': '用户加的属性' })
    const deleteCalls = env.fake.calls.deleteBlock.length
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, kind === 'removed' ? 'block_missing' : 'block_changed', kind)
    assert.equal(env.fake.calls.deleteBlock.length, deleteCalls, `${kind}: no block may be deleted on conflict`)
    assert.equal(env.journal.latest().status, 'applied')
    if (kind === 'edited') assert.equal(env.fake.blocks.get(IDS.card).some((block) => block.markdown === '用户改写过的块'), true)
  }
})

test('append undo reports partial deletion honestly and can finish only the remaining plugin blocks', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const plan = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '追加一\n\n追加二' })
  const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
  const [firstId, secondId] = applied.block_ids
  env.fake.fail.deleteBlock = (id) => {
    if (id === secondId) return new SiYuanError('删除失败', { code: 'api_error', endpoint: '/api/block/deleteBlock', apiCode: -1, data: { reason: 'writeFailed' } })
    return null
  }
  const error = await captureError(env.notes.undoLast(), 'undo_partial')
  assert.deepEqual(error.details.removed_block_ids, [firstId])
  assert.deepEqual(error.details.remaining_block_ids, [secondId])
  assert.equal(env.journal.latest().status, 'applied')
  assert.deepEqual(env.journal.latest().details.removed_block_ids, [firstId])
  assert.equal(env.fake.blocks.get(IDS.card).some((block) => block.id === firstId), false)
  assert.equal(env.fake.blocks.get(IDS.card).some((block) => block.id === secondId), true)

  delete env.fake.fail.deleteBlock
  const finished = await env.notes.undoLast()
  assert.equal(finished.ok, true)
  assert.deepEqual(finished.removed_block_ids, [firstId, secondId])
  assert.deepEqual(env.fake.blocks.get(IDS.card).map((block) => block.markdown), ['第一段', '第二段'])
  assert.equal(env.journal.latest().status, 'undone')
})

test('replace apply writes one block, returns changed IDs/summary, and undo restores the exact old Markdown', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const target = env.fake.blocks.get(IDS.card)[1]
  const plan = await env.notes.planUpdate({
    card: IDS.card, action: 'replace', block_id: target.id, markdown: '修订后的第二段',
  })
  const applied = await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
  assert.equal(applied.ok, true)
  assert.equal(applied.updated, true)
  assert.equal(applied.action, 'replace')
  assert.equal(applied.card.id, IDS.card)
  assert.equal(applied.block_id, target.id)
  assert.deepEqual(applied.block_ids, [target.id])
  assert.equal(applied.blocks[0].markdown, '修订后的第二段')
  assert.equal(applied.operation_id, 'op-test-2')
  assert.match(applied.summary, /其他块、标题、标签和属性未改动/)
  assert.deepEqual(env.fake.calls.updateBlock, [{ id: target.id, dataType: 'markdown', data: '修订后的第二段' }])
  assert.deepEqual(env.fake.blocks.get(IDS.card).map((block) => block.markdown), ['第一段', '修订后的第二段'])
  const entry = env.journal.latest()
  assert.equal(entry.type, 'replace')
  assert.equal(entry.card.title, '卡片')
  assert.equal(entry.parent.id, IDS.parent)
  assert.equal(entry.details.block_id, target.id)
  assert.equal(entry.details.old_markdown, '第二段')
  assert.equal(entry.details.new_markdown, '修订后的第二段')
  assert.equal(entry.details.verified, true)
  assert.equal(entry.details.old_attrs !== undefined && entry.details.new_attrs !== undefined, true)

  const undone = await env.notes.undoLast()
  assert.equal(undone.ok, true)
  assert.equal(undone.undone, true)
  assert.equal(undone.action, 'replace')
  assert.equal(undone.operation_id, 'op-test-2')
  assert.equal(undone.block_id, target.id)
  assert.equal(undone.restored_markdown, '第二段')
  assert.match(undone.summary, /恢复为修订前的原文/)
  assert.deepEqual(env.fake.blocks.get(IDS.card).map((block) => block.markdown), ['第一段', '第二段'])
  assert.equal(env.journal.latest().status, 'undone')
  await captureError(env.notes.undoLast(), 'already_undone')
  assert.equal(env.fake.calls.updateBlock.length, 2, 'repeat undo must not call updateBlock again')
})

test('replace undo refuses when the block was changed or the document was renamed', async (t) => {
  {
    const env = setupFeatureEnv(t)
    await createReadyCard(env)
    const target = env.fake.blocks.get(IDS.card)[1]
    const plan = await env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: target.id, markdown: '修订后' })
    await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
    await env.fake.updateBlock({ id: target.id, data: '用户又改了一次' })
    const updates = env.fake.calls.updateBlock.length
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, 'block_changed')
    assert.equal(env.fake.calls.updateBlock.length, updates)
    assert.equal(env.fake.blocks.get(IDS.card)[1].markdown, '用户又改了一次')
    assert.equal(env.journal.latest().status, 'applied')
  }
  {
    const env = setupFeatureEnv(t)
    await createReadyCard(env)
    const target = env.fake.blocks.get(IDS.card)[1]
    const plan = await env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: target.id, markdown: '修订后' })
    await env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true })
    env.fake.children.get(childKey(NOTEBOOK.id, PARENT_PATH))[0].name = '用户重命名'
    const updates = env.fake.calls.updateBlock.length
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, 'card_changed')
    assert.equal(env.fake.calls.updateBlock.length, updates)
    assert.equal(env.journal.latest().status, 'applied')
  }
})

test('undo_last deletes only the newly created document, persists across a service restart, and refuses repeats', async (t) => {
  const env = setupFeatureEnv(t)
  const created = await env.notes.createCard({ title: '刚建卡片', markdown: '正文', tags: ['摘录'] })
  assert.equal(created.ok, true)
  const other = await env.notes.createCard({ title: '更早卡片', markdown: '更早正文', destination: IDS.parent })
  // Create a fresh service instance sharing the same on-disk journal to simulate a DSH restart.
  const restarted = new SiYuanNotes({
    client: env.fake,
    getConfig: () => structuredClone(env.config),
    journal: new OperationJournal({ dataDir: env.dataDir }),
    now: () => new Date(env.clock.now.getTime()),
  })
  const undone = await restarted.undoLast()
  assert.equal(undone.ok, true)
  assert.equal(undone.action, 'create')
  assert.equal(undone.operation_id, other.operation_id)
  assert.equal(undone.removed_document_id, IDS.card2)
  assert.match(undone.summary, /删除本插件新建的卡片/)
  assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === IDS.card2), false)
  assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === created.card.id), true)
  assert.equal(env.fake.calls.removeDocById.length, 1)
  assert.equal(new OperationJournal({ dataDir: env.dataDir }).latest().status, 'undone')
  await captureError(restarted.undoLast(), 'already_undone')
  assert.equal(env.fake.calls.removeDocById.length, 1)
  assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).filter((item) => item.id === created.card.id).length, 1)
})

test('create undo refuses to delete a card the user edited or changed attributes on', async (t) => {
  for (const kind of ['edited', 'attrs']) {
    const env = setupFeatureEnv(t)
    const created = await env.notes.createCard({ title: '可撤销卡片', markdown: '原始正文', tags: ['摘录'] })
    assert.equal(created.ok, true)
    if (kind === 'edited') await env.fake.appendBlock({ parentID: IDS.card, dataType: 'markdown', data: '用户补充' })
    if (kind === 'attrs') await env.fake.setBlockAttrs(IDS.card, { tags: '想法' })
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, kind === 'edited' ? 'card_changed' : 'attributes_changed')
    assert.equal(env.fake.calls.removeDocById.length, 0)
    assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === IDS.card), true)
    assert.equal(env.journal.latest().status, 'applied')
  }
})

test('create undo refuses when the card was deleted/moved by the user, or gained a child document', async (t) => {
  {
    const env = setupFeatureEnv(t)
    await createReadyCard(env, { title: '会消失的卡片' })
    // Simulate the user deleting the card after creation; no plugin undo call was involved.
    await env.fake.removeDocById(IDS.card)
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, 'card_missing')
    assert.equal(env.fake.calls.removeDocById.length, 1)
    assert.equal(env.journal.latest().status, 'applied')
  }
  {
    const env = setupFeatureEnv(t)
    await createReadyCard(env, { title: '有子文档的卡片' })
    const child = env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).find((item) => item.id === IDS.card)
    env.fake.addChild(NOTEBOOK.id, child.path, { id: IDS.other, name: '用户新建的子文档', path: `/${IDS.other}.sy` })
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, 'child_docs_changed')
    assert.equal(env.fake.calls.removeDocById.length, 0)
    assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === IDS.card), true)
  }
})

test('undo_last reports no history, and refuses an incomplete snapshot without deleting or restoring', async (t) => {
  {
    const env = setupFeatureEnv(t)
    await captureError(env.notes.undoLast(), 'nothing_to_undo')
    assert.equal(env.journal.latest(), null)
  }
  {
    const env = setupFeatureEnv(t)
    await createReadyCard(env)
    const latest = env.journal.latest()
    env.journal.update(latest.id, { snapshot: { ...latest.snapshot, complete: false, attrs: null } })
    const error = await captureError(env.notes.undoLast(), 'undo_conflict')
    assert.equal(error.details.reason, 'snapshot_unavailable')
    assert.equal(env.fake.calls.removeDocById.length, 0)
    assert.equal(env.journal.latest().status, 'applied')
  }
})

test('a partially successful creation is still the latest journal entry and can be undone when unchanged', async (t) => {
  const env = setupFeatureEnv(t)
  env.fake.fail.setBlockAttrs = new SiYuanError('metadata denied', {
    code: 'api_error', endpoint: '/api/attr/setBlockAttrs', apiCode: -1, data: { reason: 'denied' },
  })
  const result = await env.notes.createCard({ title: '部分成功卡片', markdown: '正文', tags: ['摘录'] })
  assert.equal(result.ok, false)
  assert.equal(result.created, true)
  assert.equal(result.partial, true)
  const undone = await env.notes.undoLast()
  assert.equal(undone.ok, true)
  assert.equal(undone.removed_document_id, IDS.card)
  assert.equal(env.fake.childrenOf(NOTEBOOK.id, PARENT_PATH).some((item) => item.id === IDS.card), false)
})

test('card resolution prefers document IDs, reports ambiguity with public candidates, and never guesses', async (t) => {
  const env = setupFeatureEnv(t, {
    fake: {
      rows: [
        {
          id: IDS.parent, box: NOTEBOOK.id, path: PARENT_PATH, hpath: '/收集箱', content: '收集箱', updated: 100,
        },
        {
          id: IDS.ambigA, box: NOTEBOOK.id, path: `/${IDS.ambigA}.sy`, hpath: '/同名卡片', content: '同名卡片', updated: 90,
        },
        {
          id: IDS.ambigB, box: NOTEBOOK.id, path: `/${IDS.ambigB}.sy`, hpath: '/同名卡片', content: '同名卡片', updated: 80,
        },
      ],
    },
  })
  const error = await captureError(env.notes.planUpdate({ card: '同名卡片', action: 'append', markdown: '内容' }), 'card_ambiguous')
  assert.equal(error.details.candidates.length, 2)
  assert.deepEqual(Object.keys(error.details.candidates[0]).sort(), ['hpath', 'id', 'notebook', 'notebook_id', 'title'])
  await captureError(env.notes.planUpdate({ card: '不存在', action: 'append', markdown: '内容' }), 'card_not_found')
  await captureError(env.notes.planUpdate({ card: '   ', action: 'append', markdown: '内容' }), 'invalid_card')
  assert.equal(env.fake.calls.appendBlock.length, 0)
  // Explicit ID still resolves when the title is ambiguous.
  const byId = await env.notes.planUpdate({ card: IDS.ambigA, action: 'append', markdown: '内容' })
  assert.equal(byId.ok, true)
  assert.equal(byId.preview.card.id, IDS.ambigA)
})

test('append plan becomes stale if the document changes after preview and is never written', async (t) => {
  const env = setupFeatureEnv(t)
  await createReadyCard(env)
  const plan = await env.notes.planUpdate({ card: IDS.card, action: 'append', markdown: '计划追加' })
  await env.fake.appendBlock({ parentID: IDS.card, dataType: 'markdown', data: '预览后用户新增的内容' })
  const appendCalls = env.fake.calls.appendBlock.length
  const error = await captureError(env.notes.applyUpdate({ plan_id: plan.plan_id, confirmed: true }), 'plan_stale')
  assert.equal(error.details.reason, 'document_changed')
  assert.equal(env.fake.calls.appendBlock.length, appendCalls)
  assert.equal(env.fake.blocks.get(IDS.card).at(-1).markdown, '预览后用户新增的内容')
  assert.equal(env.journal.latest().type, 'create')
})

test('append and replace never rename the card even when a title template is configured', async (t) => {
  const env = setupFeatureEnv(t, { config: { titleTemplate: '{date}-{title}' } })
  await createReadyCard(env)
  const title = env.journal.latest().card.title
  assert.equal(title, '2026-12-28-卡片')
  const target = env.fake.blocks.get(IDS.card)[0]
  const replace = await env.notes.planUpdate({ card: IDS.card, action: 'replace', block_id: target.id, markdown: '新第一段' })
  const applied = await env.notes.applyUpdate({ plan_id: replace.plan_id, confirmed: true })
  assert.equal(applied.card.title, title)
  assert.equal(env.journal.latest().card.title, title)
  assert.equal(env.fake.calls.setBlockAttrs.length, 0)
  assert.equal(env.fake.calls.updateBlock.length, 1, 'A4 only rewrites content and does not mutate title or attributes')
})
