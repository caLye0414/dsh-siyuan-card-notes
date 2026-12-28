/**
 * Plugin-owned configuration.
 *
 * The settings page and the Host tools share this one JSON file. The DSH
 * profile's cordis.patch.yml is deliberately never read or rewritten here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_TITLE_TEMPLATE,
  DEFAULT_VOCABULARY,
  cloneVocabulary,
  normalizeTitleTemplate,
  normalizeVocabulary,
} from './card-options.js'

export const DEFAULT_BASE_URL = 'http://127.0.0.1:6806'
export const DEFAULT_CONFIG = Object.freeze({
  baseUrl: DEFAULT_BASE_URL,
  apiToken: '',
  defaultDestination: '',
  titleTemplate: DEFAULT_TITLE_TEMPLATE,
  vocabulary: DEFAULT_VOCABULARY,
})

/** A rejected configuration value, suitable for showing to the user. */
export class ConfigValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigValidationError'
    this.code = 'invalid_config'
  }
}

export function resolveDshHome(env = process.env) {
  return env.DSH_HOME ? path.resolve(env.DSH_HOME) : path.join(os.homedir(), '.dsh')
}

/** Validate and normalize the SiYuan kernel base URL. */
export function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) throw new ConfigValidationError('请填写思源 API 地址，例如 http://127.0.0.1:6806。')
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new ConfigValidationError('思源 API 地址不是有效的 URL，请填写例如 http://127.0.0.1:6806。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigValidationError('思源 API 地址只支持 http:// 或 https://。')
  }
  if (parsed.username || parsed.password) {
    throw new ConfigValidationError('请不要把用户名或密码写进 API 地址；鉴权请使用 API Token。')
  }
  parsed.hash = ''
  parsed.search = ''
  return parsed.toString().replace(/\/+$/, '')
}

function readToken(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ConfigValidationError('API Token 必须是文本。')
  if (/[\r\n]/.test(value)) throw new ConfigValidationError('API Token 不能包含换行。')
  if (value.length > 8192) throw new ConfigValidationError('API Token 过长。')
  return value.trim()
}

function readDestination(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ConfigValidationError('默认存放区域必须是文档 ID、标题或 hpath 文本。')
  const text = value.trim()
  if (text.length > 2048) throw new ConfigValidationError('默认存放区域文本过长。')
  return text
}

function readTitleTemplate(value) {
  try {
    return normalizeTitleTemplate(value)
  } catch (error) {
    throw new ConfigValidationError(error.message)
  }
}

function readVocabulary(value) {
  try {
    return normalizeVocabulary(value)
  } catch (error) {
    throw new ConfigValidationError(error.message)
  }
}

/** A small synchronous JSON store with owner-only file permissions. */
export class ConfigStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir ?? path.join(resolveDshHome(), 'siyuan-card-notes')
    this.filePath = path.join(this.dataDir, 'config.json')
    this.config = null
  }

  /** Load once, falling back to defaults only when the file does not exist. */
  load() {
    if (this.config !== null) return this.config
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        this.config = { ...DEFAULT_CONFIG, vocabulary: cloneVocabulary() }
        return this.config
      }
      if (error instanceof SyntaxError) {
        throw new ConfigValidationError(`思源卡片笔记的配置文件不是有效 JSON：${this.filePath}`)
      }
      throw error
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ConfigValidationError(`思源卡片笔记的配置文件格式不正确：${this.filePath}`)
    }
    const next = { ...DEFAULT_CONFIG, vocabulary: cloneVocabulary() }
    if (typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()) next.baseUrl = normalizeBaseUrl(parsed.baseUrl)
    if (typeof parsed.apiToken === 'string') next.apiToken = readToken(parsed.apiToken)
    if (typeof parsed.defaultDestination === 'string') next.defaultDestination = readDestination(parsed.defaultDestination)
    if (Object.hasOwn(parsed, 'titleTemplate')) next.titleTemplate = readTitleTemplate(parsed.titleTemplate)
    if (Object.hasOwn(parsed, 'vocabulary')) next.vocabulary = readVocabulary(parsed.vocabulary)
    this.config = next
    return this.config
  }

  /** The raw config, including the token; never send this object to a Client. */
  getConfig() {
    return structuredClone(this.load())
  }

  /** Safe values for the settings page. */
  getSummary() {
    const current = this.load()
    return {
      baseUrl: current.baseUrl,
      defaultDestination: current.defaultDestination,
      titleTemplate: current.titleTemplate,
      vocabulary: cloneVocabulary(current.vocabulary),
      hasToken: current.apiToken.length > 0,
      configPath: this.filePath,
    }
  }

  /**
   * Merge a partial settings form update and persist it atomically.
   * An omitted/blank apiToken keeps the stored token; clearToken removes it.
   */
  update(input = {}) {
    const current = this.load()
    const next = { ...current }
    if (Object.hasOwn(input, 'baseUrl')) next.baseUrl = normalizeBaseUrl(input.baseUrl)
    if (Object.hasOwn(input, 'defaultDestination')) next.defaultDestination = readDestination(input.defaultDestination)
    if (Object.hasOwn(input, 'titleTemplate')) next.titleTemplate = readTitleTemplate(input.titleTemplate)
    if (Object.hasOwn(input, 'vocabulary')) next.vocabulary = readVocabulary(input.vocabulary)
    if (input.clearToken === true) next.apiToken = ''
    else if (typeof input.apiToken === 'string' && input.apiToken.trim().length > 0) {
      next.apiToken = readToken(input.apiToken)
    }

    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    try { fs.chmodSync(this.dataDir, 0o700) } catch {}
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
      try { fs.chmodSync(this.filePath, 0o600) } catch {}
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }) } catch {}
      throw error
    }
    this.config = next
    return this.getSummary()
  }
}
