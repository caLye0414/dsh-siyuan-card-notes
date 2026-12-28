import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSiYuanNotesTools } from '../lib/siyuan-notes.js'
import { SiYuanError } from '../lib/siyuan-client.js'
import { IDS } from './helpers/fake-siyuan.mjs'
import { setupFeatureEnv } from './helpers/feature-env.mjs'

function toolsFor(notes) {
  return Object.fromEntries(createSiYuanNotesTools(notes).map((tool) => [tool.name, tool]))
}

test('save_card and save_excerpt tool wrappers forward metadata/source and return partial failures as ok:false', async (t) => {
  const env = setupFeatureEnv(t)
  const tools = toolsFor(env.notes)
  const saved = await tools.siyuan_notes_save_card.execute({
    title: '工具保存',
    markdown: '正文',
    tags: ['想法'],
    properties: { 状态: '待整理' },
    source: { type: '网页', title: '来源网页', url: 'https://example.com' },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.tags, ['想法'])
  assert.deepEqual(saved.properties, {
    status: '待整理', 'source-type': '网页', 'recorded-date': '2026-12-28',
  })
  assert.equal(saved.operation_id, 'op-test-1')
  assert.equal(saved.card.id, IDS.card)

  const excerpt = await tools.siyuan_notes_save_excerpt.execute({
    title: '摘录工具',
    excerpt: '原文一行\n原文二行',
    annotation: '批注',
    tags: ['摘录'],
    destination: IDS.parent,
  })
  assert.equal(excerpt.ok, true)
  assert.equal(excerpt.card.id, IDS.card2)
  assert.deepEqual(excerpt.properties, { type: '摘录' })

  const invalid = await tools.siyuan_notes_save_excerpt.execute({ title: '无效', excerpt: '   ' })
  assert.deepEqual(invalid, {
    ok: false, error: { code: 'empty_excerpt', message: '原文摘录 excerpt 不能为空。' },
  })

  env.fake.fail.setBlockAttrs = new SiYuanError('思源返回错误：属性写入失败', {
    code: 'api_error', endpoint: '/api/attr/setBlockAttrs', apiCode: -1, data: { reason: 'denied' },
  })
  const partial = await tools.siyuan_notes_save_card.execute({
    title: '部分成功工具', markdown: '正文', tags: ['摘录'],
  })
  assert.equal(partial.ok, false)
  assert.equal(partial.created, true)
  assert.equal(partial.partial, true)
  assert.equal(partial.error.code, 'metadata_write_failed')
  assert.deepEqual(partial.applied, { tags: [], properties: {} })
})

test('plan/apply/undo tools execute the two-phase workflow and expose safe structured errors', async (t) => {
  const env = setupFeatureEnv(t)
  const tools = toolsFor(env.notes)
  const created = await tools.siyuan_notes_save_card.execute({ title: '流程卡片', markdown: '第一段\n\n第二段' })
  assert.equal(created.ok, true)
  const listing = await tools.siyuan_notes_plan_update.execute({ card: IDS.card, action: 'replace' })
  assert.equal(listing.needs_block_selection, true)
  const blockId = listing.candidates[1].block_id
  const preview = await tools.siyuan_notes_plan_update.execute({
    card: IDS.card, action: 'replace', block_id: blockId, markdown: '工具修订后的第二段',
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.preview.block_id, blockId)
  assert.equal(preview.preview.before, '第二段')
  assert.equal(preview.preview.after, '工具修订后的第二段')

  const unconfirmed = await tools.siyuan_notes_apply_update.execute({ plan_id: preview.plan_id, confirmed: false })
  assert.equal(unconfirmed.ok, false)
  assert.equal(unconfirmed.error.code, 'confirmation_required')
  assert.equal(env.fake.calls.updateBlock.length, 0)

  const applied = await tools.siyuan_notes_apply_update.execute({ plan_id: preview.plan_id, confirmed: true })
  assert.equal(applied.ok, true)
  assert.equal(applied.action, 'replace')
  assert.deepEqual(applied.block_ids, [blockId])
  assert.equal(applied.blocks[0].markdown, '工具修订后的第二段')
  assert.equal(typeof applied.summary, 'string')
  assert.equal(applied.operation_id, 'op-test-2')

  const undone = await tools.siyuan_notes_undo_last.execute({})
  assert.equal(undone.ok, true)
  assert.equal(undone.action, 'replace')
  assert.equal(undone.restored_markdown, '第二段')
  assert.equal(env.fake.blocks.get(IDS.card)[1].markdown, '第二段')

  const repeated = await tools.siyuan_notes_undo_last.execute({})
  assert.equal(repeated.ok, false)
  assert.equal(repeated.error.code, 'already_undone')
  assert.equal(repeated.error.reason, 'already_undone')
  assert.equal(Object.hasOwn(repeated.error, 'details'), false)
})

test('undo tool exposes partial-deletion block IDs and error envelopes for stale/missing targets', async (t) => {
  const env = setupFeatureEnv(t)
  const tools = toolsFor(env.notes)
  await tools.siyuan_notes_save_card.execute({ title: '追加撤销', markdown: '原始段落' })
  const preview = await tools.siyuan_notes_plan_update.execute({ card: IDS.card, action: 'append', markdown: '新增一\n\n新增二' })
  const applied = await tools.siyuan_notes_apply_update.execute({ plan_id: preview.plan_id, confirmed: true })
  assert.equal(applied.ok, true)
  const [firstId, secondId] = applied.block_ids
  env.fake.fail.deleteBlock = (id) => {
    if (id === secondId) return new SiYuanError('删除失败', { code: 'api_error', endpoint: '/api/block/deleteBlock', apiCode: -1 })
    return null
  }
  const partial = await tools.siyuan_notes_undo_last.execute({})
  assert.equal(partial.ok, false)
  assert.equal(partial.error.code, 'undo_partial')
  assert.equal(partial.error.reason, 'partial')
  assert.deepEqual(partial.error.removed_block_ids, [firstId])
  assert.deepEqual(partial.error.remaining_block_ids, [secondId])
  assert.equal(Object.hasOwn(partial.error, 'details'), false)

  const expired = await tools.siyuan_notes_plan_update.execute({ card: IDS.card, action: 'append', markdown: '过期内容' })
  env.clock.now = new Date(env.clock.now.getTime() + 16 * 60 * 1000)
  const stale = await tools.siyuan_notes_apply_update.execute({ plan_id: expired.plan_id, confirmed: true })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'plan_expired')
})
