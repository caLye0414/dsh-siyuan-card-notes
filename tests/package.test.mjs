import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { API_BASE } from '../lib/settings-routes.js'

const testsDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testsDir, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const isFile = (relative) => {
  try { return fs.statSync(path.join(root, relative)).isFile() } catch { return false }
}
const isDirectory = (relative) => {
  try { return fs.statSync(path.join(root, relative)).isDirectory() } catch { return false }
}

/** Does npm's "files" whitelist include this repo-relative file? */
function coveredByFiles(relative) {
  if (relative === 'package.json') return true // npm always packs package.json
  return pkg.files.some((entry) => {
    if (entry === relative) return true
    if (!entry.includes('*') && !path.extname(entry) && relative.startsWith(`${entry}/`)) return true
    if (entry.includes('*')) {
      const pattern = new RegExp(`^${entry.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
      if (pattern.test(relative)) return true
    }
    return false
  })
}

test('package.json is a well-formed ESM DSH bundle manifest', () => {
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.name, '@calye0414/dsh-siyuan-card-notes')
  assert.equal(typeof pkg.version, 'string')
  assert.match(pkg.version, /^\d+\.\d+\.\d+/)
  assert.equal(pkg.engines?.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.ok(Array.isArray(pkg.dsh?.client?.inject))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
  assert.equal(isFile('cordis.patch.yml'), true)
  const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id:\s*dsh-siyuan-card-notes/)
  assert.match(patch, /name:\s*['"]?@calye0414\/dsh-siyuan-card-notes['"]?/)
})

test('every static and wildcard export resolves to an existing file inside the package', () => {
  assert.ok(pkg.exports && typeof pkg.exports === 'object')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')

  for (const [key, target] of Object.entries(pkg.exports)) {
    assert.equal(typeof target, 'string', key)
    assert.ok(target.startsWith('./'), `${key} must stay inside the package`)
    if (!target.includes('*')) {
      assert.equal(isFile(target.slice(2)), true, `export ${key} -> ${target} is missing`)
      assert.equal(coveredByFiles(target.slice(2)), true, `export ${key} -> ${target} is not in files[]`)
    }
  }

  const localeFiles = fs.readdirSync(path.join(root, 'locale')).filter((name) => name.endsWith('.json'))
  assert.ok(localeFiles.includes('en.json'))
  assert.ok(localeFiles.includes('zh.json'))
  for (const name of localeFiles) {
    const relative = `locale/${name}`
    assert.equal(isFile(relative), true, relative)
    assert.equal(coveredByFiles(relative), true, `${relative} is not in files[]`)
    const locale = JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'))
    assert.equal(typeof locale.meta?.title, 'string', relative)
    assert.ok(locale.meta.title.length > 0, relative)
    assert.equal(typeof locale.meta?.description, 'string', relative)
    assert.ok(locale.meta.description.length > 0, relative)
  }
  const icon = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8')
  assert.match(icon, /<svg[\s>]/)
})

test('files[] lists real entries and covers every runtime module and export', () => {
  assert.ok(Array.isArray(pkg.files))
  assert.ok(pkg.files.includes('index.js'))
  assert.ok(pkg.files.includes('client.js'))
  assert.ok(pkg.files.includes('lib'))
  for (const required of ['index.js', 'client.js', 'LICENSE', 'README.md', 'cordis.patch.yml', 'icon.svg', 'package.json']) {
    assert.equal(isFile(required), true, `required file ${required} is missing`)
  }
  // README links to this guide; it must exist and be packed with the plugin.
  assert.equal(isFile('docs/GUIDE.md'), true)
  assert.equal(coveredByFiles('docs/GUIDE.md'), true)
  assert.equal(isDirectory('lib'), true)
  for (const entry of pkg.files) {
    if (entry === 'package.json') continue
    if (entry.includes('*')) {
      assert.ok(coveredByFiles(entry.replace('*', entry.startsWith('locale/') ? 'zh' : 'x')), `pattern ${entry} should match something`)
    } else {
      const absolute = path.join(root, entry)
      assert.equal(fs.existsSync(absolute), true, `files[] entry ${entry} does not exist`)
    }
  }
  const runtimeModules = [
    'index.js', 'client.js',
    'lib/card-options.js', 'lib/config-store.js', 'lib/notes-error.js', 'lib/operation-journal.js',
    'lib/siyuan-client.js', 'lib/siyuan-notes.js', 'lib/settings-routes.js',
  ]
  for (const relative of runtimeModules) {
    assert.equal(isFile(relative), true, `${relative} is missing`)
    assert.equal(coveredByFiles(relative), true, `${relative} would not be packed`)
  }
  assert.equal(coveredByFiles('lib/helpers/not-real.js'), true)
  assert.equal(coveredByFiles('tests/anything.test.mjs'), false)
  assert.equal(coveredByFiles('README.md'), true)
  assert.equal(coveredByFiles('LICENSE'), true)
})

test('all production JavaScript files pass `node --check` as ESM', () => {
  const files = [
    'index.js', 'client.js',
    'lib/card-options.js', 'lib/config-store.js', 'lib/notes-error.js', 'lib/operation-journal.js',
    'lib/siyuan-client.js', 'lib/siyuan-notes.js', 'lib/settings-routes.js',
  ]
  for (const relative of files) {
    const result = spawnSync(process.execPath, ['--check', path.join(root, relative)], {
      cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, `${relative} failed syntax check:\n${result.stderr}\n${result.stdout}`)
  }
})

test('the host entry exports its contract and apply() registers seven tools and one owner-only settings prefix', async () => {
  const host = await import('../index.js')
  assert.equal(host.name, 'dsh-siyuan-card-notes')
  assert.deepEqual(host.inject, ['tools', 'webServer'])
  assert.equal(typeof host.apply, 'function')

  const previousHome = process.env.DSH_HOME
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-host-entry-test-'))
  try {
    process.env.DSH_HOME = home
    const registeredTools = []
    const serverRegistrations = []
    const effects = []
    const ctx = {
      tools: { register(tool) { registeredTools.push(tool); return () => { tool.disposed = true } } },
      webServer: { register(options) { serverRegistrations.push(options); return () => { options.disposed = true } } },
      effect(factory, label) {
        const dispose = factory()
        effects.push({ dispose, label })
      },
    }
    host.apply(ctx)

    assert.deepEqual(registeredTools.map((tool) => tool.name), [
      'siyuan_notes_list_areas', 'siyuan_notes_save_card', 'siyuan_notes_check',
      'siyuan_notes_save_excerpt', 'siyuan_notes_plan_update', 'siyuan_notes_apply_update', 'siyuan_notes_undo_last',
    ])
    assert.equal(serverRegistrations.length, 1)
    const route = serverRegistrations[0]
    assert.equal(route.kind, 'prefix')
    assert.equal(route.path, API_BASE)
    assert.equal(route.auth, 'required')
    assert.equal(typeof route.handler, 'function')
    assert.equal(effects.length, 2)
    // Loading the plugin must not create or touch any config under DSH_HOME.
    assert.deepEqual(fs.readdirSync(home), [])

    for (const { dispose } of effects) assert.equal(typeof dispose, 'function')
    for (const { dispose } of effects) dispose()
    assert.equal(registeredTools.every((tool) => tool.disposed === true), true)
    assert.equal(route.disposed, true)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})
