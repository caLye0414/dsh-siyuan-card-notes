/** Host half of 思源卡片笔记: seven model tools plus the settings-page routes. */
import { ConfigStore } from './lib/config-store.js'
import { OperationJournal } from './lib/operation-journal.js'
import { SiYuanClient } from './lib/siyuan-client.js'
import { SiYuanNotes, createSiYuanNotesTools } from './lib/siyuan-notes.js'
import { API_BASE, createSettingsHandler } from './lib/settings-routes.js'

export const name = 'dsh-siyuan-card-notes'

/** ctx.tools is required; the Web settings card uses the Web server's routes. */
export const inject = ['tools', 'webServer']

export function apply(ctx) {
  const store = new ConfigStore()
  const getConfig = () => store.getConfig()
  const client = new SiYuanClient({ getConfig })
  const journal = new OperationJournal({ dataDir: store.dataDir })
  const notes = new SiYuanNotes({ client, getConfig, journal })
  const tools = createSiYuanNotesTools(notes)

  ctx.effect(() => {
    const disposers = tools.map((tool) => ctx.tools.register(tool))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'siyuan-card-notes: model tools')

  const handler = createSettingsHandler({ store, notes })
  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: API_BASE,
      auth: 'required',
      handler,
    })
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }, 'siyuan-card-notes: settings routes')
}
