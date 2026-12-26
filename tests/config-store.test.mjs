import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ConfigStore,
  ConfigValidationError,
  DEFAULT_BASE_URL,
  DEFAULT_CONFIG,
  normalizeBaseUrl,
  resolveDshHome,
} from '../lib/config-store.js'

let root
let dataDir
let store

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-config-test-'))
  dataDir = path.join(root, 'data')
  store = new ConfigStore({ dataDir })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function isValidationError(error, code = 'invalid_config') {
  assert.ok(error instanceof ConfigValidationError, `expected ConfigValidationError, got ${error}`)
  assert.equal(error.name, 'ConfigValidationError')
  assert.equal(error.code, code)
  return true
}

const isPosix = process.platform !== 'win32'

test('missing config file yields defaults without creating any file', () => {
  assert.deepEqual(store.load(), {
    baseUrl: 'http://127.0.0.1:6806',
    apiToken: '',
    defaultDestination: '',
  })
  assert.deepEqual(DEFAULT_CONFIG, {
    baseUrl: DEFAULT_BASE_URL,
    apiToken: '',
    defaultDestination: '',
  })
  assert.equal(Object.isFrozen(DEFAULT_CONFIG), true)
  assert.deepEqual(store.getSummary(), {
    baseUrl: 'http://127.0.0.1:6806',
    defaultDestination: '',
    hasToken: false,
    configPath: path.join(dataDir, 'config.json'),
  })
  assert.equal(fs.existsSync(dataDir), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'config.json')), false)
})

test('getConfig returns a defensive copy, not the live config object', () => {
  store.update({ apiToken: 'secret-value', defaultDestination: '收集箱' })
  const first = store.getConfig()
  first.apiToken = 'tampered'
  first.defaultDestination = 'tampered'
  assert.equal(store.getConfig().apiToken, 'secret-value')
  assert.equal(store.getConfig().defaultDestination, '收集箱')
  assert.equal(store.getSummary().hasToken, true)
})

test('update normalizes values, persists atomically, and fixes owner-only permissions', () => {
  const summary = store.update({
    baseUrl: '  http://127.0.0.1:6807/  ',
    apiToken: '  secret-token  ',
    defaultDestination: '  收集箱  ',
  })
  assert.deepEqual(summary, {
    baseUrl: 'http://127.0.0.1:6807',
    defaultDestination: '收集箱',
    hasToken: true,
    configPath: path.join(dataDir, 'config.json'),
  })
  assert.equal(Object.hasOwn(summary, 'apiToken'), false)
  assert.equal(JSON.stringify(summary).includes('secret-token'), false)

  const filePath = path.join(dataDir, 'config.json')
  const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  assert.deepEqual(onDisk, {
    baseUrl: 'http://127.0.0.1:6807',
    apiToken: 'secret-token',
    defaultDestination: '收集箱',
  })
  // No temporary file is left behind by the write+rename.
  assert.deepEqual(fs.readdirSync(dataDir), ['config.json'])

  if (isPosix) {
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600)
  }

  const reloaded = new ConfigStore({ dataDir })
  assert.deepEqual(reloaded.getConfig(), onDisk)
  assert.deepEqual(reloaded.getSummary(), summary)
})

test('a fresh update persists and a later partial update keeps untouched values', () => {
  store.update({ baseUrl: 'https://notes.example.com/siyuan/', apiToken: 'token-1', defaultDestination: '收件箱' })
  store.update({ defaultDestination: '项目/收集' })
  assert.deepEqual(store.getConfig(), {
    baseUrl: 'https://notes.example.com/siyuan',
    apiToken: 'token-1',
    defaultDestination: '项目/收集',
  })
  store.update({ baseUrl: 'http://127.0.0.1:6806/' })
  assert.deepEqual(store.getConfig(), {
    baseUrl: 'http://127.0.0.1:6806',
    apiToken: 'token-1',
    defaultDestination: '项目/收集',
  })
  assert.deepEqual(new ConfigStore({ dataDir }).getConfig(), store.getConfig())
})

test('an omitted or blank apiToken keeps the stored token', () => {
  store.update({ apiToken: 'original-secret' })
  for (const input of [{}, { apiToken: '' }, { apiToken: '   ' }, { apiToken: '\t\t' }, { defaultDestination: '收集箱' }]) {
    const summary = store.update(input)
    assert.equal(summary.hasToken, true)
    assert.equal(store.getConfig().apiToken, 'original-secret')
    assert.equal(JSON.stringify(summary).includes('original-secret'), false)
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).apiToken, 'original-secret')
})

test('clearToken removes the stored token and a later real token can be saved again', () => {
  store.update({ apiToken: 'first-secret' })
  const cleared = store.update({ clearToken: true })
  assert.equal(cleared.hasToken, false)
  assert.equal(Object.hasOwn(cleared, 'apiToken'), false)
  assert.equal(store.getConfig().apiToken, '')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).apiToken, '')
  assert.equal(new ConfigStore({ dataDir }).getSummary().hasToken, false)

  assert.equal(store.update({ apiToken: 'second-secret' }).hasToken, true)
  assert.equal(store.getConfig().apiToken, 'second-secret')
})

test('clearToken wins when a token is sent in the same update', () => {
  store.update({ apiToken: 'old-secret' })
  const summary = store.update({ clearToken: true, apiToken: 'new-secret' })
  assert.equal(summary.hasToken, false)
  assert.equal(store.getConfig().apiToken, '')
  assert.equal(new ConfigStore({ dataDir }).getConfig().apiToken, '')
})

test('normalizeBaseUrl strips query, fragment, userinfo-free trailing slashes, and whitespace', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:6806/'), 'http://127.0.0.1:6806')
  assert.equal(normalizeBaseUrl('  https://notes.example.com/siyuan///  '), 'https://notes.example.com/siyuan')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:6806/base/?x=1&y=2#section'), 'http://127.0.0.1:6806/base')
  assert.equal(normalizeBaseUrl(' https://notes.example.com:443/ '), 'https://notes.example.com')
  assert.equal(normalizeBaseUrl('http://localhost:6806'), 'http://localhost:6806')
})

test('normalizeBaseUrl rejects empty, malformed, non-http, and credential-bearing URLs', () => {
  const invalid = [
    undefined, null, 42, {}, [],
    '', '   ', 'not a url', '127.0.0.1:6806',
    'ftp://127.0.0.1:6806', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,hi',
    'http://user:pass@127.0.0.1:6806', 'http://user@127.0.0.1:6806', 'https://:secret@notes.example.com',
  ]
  for (const value of invalid) {
    assert.throws(() => normalizeBaseUrl(value), (error) => isValidationError(error), `should reject ${JSON.stringify(value)}`)
  }
})

test('a rejected update leaves memory, disk, and token untouched', () => {
  store.update({ baseUrl: 'http://127.0.0.1:6806', apiToken: 'keep-me', defaultDestination: '收集箱' })
  const filePath = path.join(dataDir, 'config.json')
  const before = fs.readFileSync(filePath, 'utf8')

  assert.throws(
    () => store.update({ baseUrl: 'ftp://127.0.0.1:6806', apiToken: 'attacker', defaultDestination: '别处' }),
    (error) => isValidationError(error),
  )
  assert.throws(
    () => store.update({ baseUrl: 'http://user:pass@127.0.0.1:6806', apiToken: 'attacker' }),
    (error) => isValidationError(error),
  )
  assert.deepEqual(store.getConfig(), {
    baseUrl: 'http://127.0.0.1:6806',
    apiToken: 'keep-me',
    defaultDestination: '收集箱',
  })
  assert.equal(fs.readFileSync(filePath, 'utf8'), before)

  assert.throws(() => store.update({ apiToken: 'bad\ntoken' }), (error) => isValidationError(error))
  assert.throws(() => store.update({ apiToken: 'x'.repeat(8193) }), (error) => isValidationError(error))
  assert.throws(() => store.update({ defaultDestination: 123 }), (error) => isValidationError(error))
  assert.throws(() => store.update({ defaultDestination: 'x'.repeat(2049) }), (error) => isValidationError(error))
  assert.equal(store.getConfig().apiToken, 'keep-me')
  assert.equal(fs.readFileSync(filePath, 'utf8'), before)
})

test('load rejects corrupt or non-object config files but tolerates unknown keys', () => {
  fs.mkdirSync(dataDir, { recursive: true })
  const filePath = path.join(dataDir, 'config.json')
  for (const text of ['{not json', '', 'null', '[]', '"text"', '42', 'true']) {
    fs.writeFileSync(filePath, text)
    assert.throws(() => { new ConfigStore({ dataDir }).load() }, (error) => isValidationError(error), `should reject ${JSON.stringify(text)}`)
  }
  fs.writeFileSync(filePath, JSON.stringify({
    baseUrl: 'http://127.0.0.1:6806/',
    apiToken: '  stored-token  ',
    defaultDestination: '  收集箱  ',
    unexpected: 'ignored',
  }))
  assert.deepEqual(new ConfigStore({ dataDir }).getConfig(), {
    baseUrl: 'http://127.0.0.1:6806',
    apiToken: 'stored-token',
    defaultDestination: '收集箱',
  })
})

test('empty object config loads as defaults and DSH_HOME selects the default data directory', () => {
  const previous = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = root
    const defaultStore = new ConfigStore()
    assert.equal(defaultStore.dataDir, path.join(root, 'siyuan-card-notes'))
    assert.equal(defaultStore.filePath, path.join(root, 'siyuan-card-notes', 'config.json'))
    assert.equal(resolveDshHome({ DSH_HOME: root }), path.resolve(root))
    assert.equal(resolveDshHome({}), path.join(os.homedir(), '.dsh'))
    fs.mkdirSync(defaultStore.dataDir, { recursive: true })
    fs.writeFileSync(defaultStore.filePath, '{}')
    assert.deepEqual(defaultStore.load(), { ...DEFAULT_CONFIG })
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})
