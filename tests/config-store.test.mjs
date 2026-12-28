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
import { DEFAULT_TITLE_TEMPLATE, DEFAULT_VOCABULARY } from '../lib/card-options.js'

const CARD_DEFAULTS = () => ({
  titleTemplate: DEFAULT_TITLE_TEMPLATE,
  vocabulary: structuredClone(DEFAULT_VOCABULARY),
})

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
    ...CARD_DEFAULTS(),
  })
  assert.deepEqual(DEFAULT_CONFIG, {
    baseUrl: DEFAULT_BASE_URL,
    apiToken: '',
    defaultDestination: '',
    ...CARD_DEFAULTS(),
  })
  assert.equal(Object.isFrozen(DEFAULT_CONFIG), true)
  assert.deepEqual(store.getSummary(), {
    baseUrl: 'http://127.0.0.1:6806',
    defaultDestination: '',
    ...CARD_DEFAULTS(),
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
    ...CARD_DEFAULTS(),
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
    ...CARD_DEFAULTS(),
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
    ...CARD_DEFAULTS(),
  })
  store.update({ baseUrl: 'http://127.0.0.1:6806/' })
  assert.deepEqual(store.getConfig(), {
    baseUrl: 'http://127.0.0.1:6806',
    apiToken: 'token-1',
    defaultDestination: '项目/收集',
    ...CARD_DEFAULTS(),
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
    ...CARD_DEFAULTS(),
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
    ...CARD_DEFAULTS(),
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

test('title template and vocabulary are persisted, normalized, and reloaded', () => {
  const vocabulary = {
    tags: ['读书', '待办'],
    properties: [{ key: 'rating', label: '评分', options: ['高', '中', '低'] }],
  }
  const summary = store.update({ titleTemplate: '  {date}-{type}：{title}  ', vocabulary })
  assert.equal(summary.titleTemplate, '{date}-{type}：{title}')
  assert.deepEqual(summary.vocabulary, vocabulary)
  assert.deepEqual(new ConfigStore({ dataDir }).getSummary().vocabulary, vocabulary)
  assert.equal(new ConfigStore({ dataDir }).getConfig().titleTemplate, '{date}-{type}：{title}')
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'))
  assert.equal(onDisk.titleTemplate, '{date}-{type}：{title}')
  assert.deepEqual(onDisk.vocabulary, vocabulary)
  // A later partial update keeps both card-policy settings.
  store.update({ defaultDestination: '新区域' })
  assert.equal(store.getConfig().titleTemplate, '{date}-{type}：{title}')
  assert.deepEqual(store.getConfig().vocabulary, vocabulary)
})

test('invalid title templates and vocabularies are rejected atomically', () => {
  store.update({ titleTemplate: '{date}-{title}', vocabulary: { tags: ['读书'], properties: [] } })
  const before = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')
  for (const input of [
    { titleTemplate: '{title}-{unknown}' },
    { titleTemplate: '{title' },
    { titleTemplate: '' },
    { titleTemplate: 42 },
    { vocabulary: { tags: ['重复', '重复'], properties: [] } },
    { vocabulary: { tags: ['a,b'], properties: [] } },
    { vocabulary: { tags: ['x'], properties: [{ key: 'bad_key', label: '坏字段', options: ['a'] }] } },
    { vocabulary: { tags: ['x'], properties: [{ key: 'title', label: '标题', format: 'text' }] } },
    { vocabulary: { tags: ['x'], properties: [], reserved: true } },
    { titleTemplate: '{date}-{title}', vocabulary: { tags: [42], properties: [] } },
  ]) {
    assert.throws(() => store.update(input), (error) => isValidationError(error), JSON.stringify(input))
    assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), before)
    assert.equal(store.getConfig().titleTemplate, '{date}-{title}')
    assert.deepEqual(store.getConfig().vocabulary, { tags: ['读书'], properties: [] })
  }
})

test('legacy config files load new defaults without migration and return defensive vocabulary copies', () => {
  fs.mkdirSync(dataDir, { recursive: true })
  const filePath = path.join(dataDir, 'config.json')
  const legacy = JSON.stringify({ baseUrl: 'http://127.0.0.1:6806', apiToken: 'legacy-token', defaultDestination: '旧区域' })
  fs.writeFileSync(filePath, legacy)
  const loaded = new ConfigStore({ dataDir })
  assert.deepEqual(loaded.getConfig(), {
    baseUrl: 'http://127.0.0.1:6806', apiToken: 'legacy-token', defaultDestination: '旧区域', ...CARD_DEFAULTS(),
  })
  assert.equal(fs.readFileSync(filePath, 'utf8'), legacy, 'loading must not rewrite or migrate the old file')
  const first = loaded.getConfig()
  first.vocabulary.tags.push('tampered')
  first.vocabulary.properties[0].options.push('tampered')
  const second = loaded.getConfig()
  assert.equal(second.vocabulary.tags.includes('tampered'), false)
  assert.equal(second.vocabulary.properties[0].options.includes('tampered'), false)
})
