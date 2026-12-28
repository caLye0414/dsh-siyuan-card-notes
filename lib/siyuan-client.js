/** Minimal SiYuan kernel HTTP client. Uses only Node's built-in fetch. */

export class SiYuanError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'SiYuanError'
    this.code = options.code ?? 'siyuan_error'
    this.endpoint = options.endpoint
    this.apiCode = options.apiCode
    this.data = options.data
  }
}

export class SiYuanClient {
  constructor(options = {}) {
    this.getConfig = options.getConfig
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 15000
    if (typeof this.getConfig !== 'function') throw new TypeError('SiYuanClient requires getConfig()')
  }

  async request(endpoint, payload = {}, signal) {
    const config = this.getConfig()
    const base = String(config.baseUrl ?? '').replace(/\/+$/, '')
    const token = typeof config.apiToken === 'string' ? config.apiToken : ''
    const controller = new AbortController()
    let timedOut = false
    let timer
    const onAbort = () => controller.abort(signal.reason)
    if (signal) {
      if (signal.aborted) throw new SiYuanError('思源请求已取消。', { code: 'aborted', endpoint })
      signal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('timeout'))
    }, this.timeoutMs)

    let response
    try {
      response = await this.fetchImpl(`${base}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Token ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
    } catch (error) {
      if (signal?.aborted) throw new SiYuanError('思源请求已取消。', { code: 'aborted', endpoint, cause: error })
      if (timedOut) {
        throw new SiYuanError(
          `连接思源超时（${Math.round(this.timeoutMs / 1000)} 秒）。请确认思源已启动，API 地址 ${base} 正确。`,
          { code: 'timeout', endpoint, cause: error },
        )
      }
      throw new SiYuanError(
        `无法连接思源内核（${base}）。请确认思源已启动、API 地址正确，并检查网络或 API Token。`,
        { code: 'unreachable', endpoint, cause: error },
      )
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }

    if (!response.ok) {
      throw new SiYuanError(`思源内核返回 HTTP ${response.status}。请检查 API Token 与 API 地址。`, {
        code: 'http_error', endpoint,
      })
    }
    let envelope
    try {
      envelope = await response.json()
    } catch (error) {
      throw new SiYuanError('思源内核返回了无法解析的响应；请确认 API 地址指向思源内核而不是其他服务。', {
        code: 'invalid_response', endpoint, cause: error,
      })
    }
    if (envelope === null || typeof envelope !== 'object' || typeof envelope.code !== 'number') {
      throw new SiYuanError('思源内核响应格式不正确；请确认 API 地址指向思源内核。', {
        code: 'invalid_response', endpoint,
      })
    }
    if (envelope.code !== 0) {
      const reason = envelope.data && typeof envelope.data === 'object' && typeof envelope.data.reason === 'string'
        ? `（${envelope.data.reason}）` : ''
      throw new SiYuanError(`思源返回错误：${envelope.msg || '未知错误'}${reason}`, {
        code: 'api_error', endpoint, apiCode: envelope.code, data: envelope.data,
      })
    }
    return envelope.data
  }

  async version(signal) {
    const data = await this.request('/api/system/version', {}, signal)
    return typeof data === 'string' ? data : String(data ?? '')
  }

  async lsNotebooks(signal) {
    const data = await this.request('/api/notebook/lsNotebooks', {}, signal)
    const list = data && Array.isArray(data.notebooks) ? data.notebooks : Array.isArray(data) ? data : []
    return list
      .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
      .map((item) => ({ id: item.id, name: String(item.name ?? ''), closed: item.closed === true }))
  }

  async querySql(stmt, signal) {
    const data = await this.request('/api/query/sql', { stmt }, signal)
    return Array.isArray(data) ? data : []
  }

  /** The ID-based safe creation API supplied by current SiYuan versions. */
  async createDocByParent(payload, signal) {
    return this.request('/api/filetree/createDocByParent', payload, signal)
  }

  /** Immediate children of a document; unlike SQL, this sees a just-created child. */
  async listDocsByPath(notebook, path, signal) {
    const data = await this.request('/api/filetree/listDocsByPath', { notebook, path }, signal)
    return data && Array.isArray(data.files) ? data.files : []
  }

  /* ------------------------- card authoring / undo ------------------------- */

  async getBlockAttrs(id, signal) {
    const data = await this.request('/api/attr/getBlockAttrs', { id }, signal)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  }

  async setBlockAttrs(id, attrs, signal) {
    return this.request('/api/attr/setBlockAttrs', { id, attrs }, signal)
  }

  async getBlockInfo(id, signal) {
    const data = await this.request('/api/block/getBlockInfo', { id }, signal)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  }

  async getHPathById(id, signal) {
    const data = await this.request('/api/filetree/getHPathByID', { id }, signal)
    return typeof data === 'string' ? data : ''
  }

  /** Direct content blocks with their Markdown; used for candidates and snapshots. */
  async getChildBlocks(id, signal) {
    const data = await this.request('/api/block/getChildBlocks', { id }, signal)
    if (!Array.isArray(data)) return []
    return data
      .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
      .map((item) => ({
        id: item.id,
        type: typeof item.type === 'string' ? item.type : '',
        subType: typeof item.subType === 'string' ? item.subType : typeof item.sub_type === 'string' ? item.sub_type : '',
        markdown: typeof item.markdown === 'string' ? item.markdown : typeof item.content === 'string' ? item.content : '',
      }))
  }

  async appendBlock(payload, signal) {
    return this.request('/api/block/appendBlock', payload, signal)
  }

  async updateBlock(payload, signal) {
    return this.request('/api/block/updateBlock', payload, signal)
  }

  async deleteBlock(id, signal) {
    return this.request('/api/block/deleteBlock', { id }, signal)
  }

  async removeDocById(id, signal) {
    return this.request('/api/filetree/removeDocByID', { id }, signal)
  }
}
