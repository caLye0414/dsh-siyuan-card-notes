/**
 * Browser half of 思源卡片笔记.
 *
 * The settings card lives on this bundle's page in the Plugins view. It talks
 * only to this plugin's owner-authenticated Host routes; the API token is
 * write-only here (the Host answers with hasToken, never with the token).
 */
window.__ModuleLoader__.load({
  id: '@calye0414/dsh-siyuan-card-notes',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'siyuanCardNotes'
    const PACKAGE = '@calye0414/dsh-siyuan-card-notes'
    const API_BASE = '/api/siyuan-card-notes-1f6d8e2a'
    const CLIENT_HEADER = 'x-dsh-siyuan-notes'

    const zh = {
      heading: '卡片存放设置',
      intro: '设置默认存放区域后，聊天里让你记卡片时可以省略目标；也可以每次在对话里指定另一个文档。',
      defaultLabel: '默认存放区域',
      defaultHint: '可不填。填父文档的完整标题（须唯一）、以 / 开头的 hpath，或完整文档 ID（思源中右键文档可复制 ID）。同名时请填 ID。',
      defaultPlaceholder: '例如：卡片笔记',
      titleTemplateLabel: '卡片标题模板',
      titleTemplateHint: '仅用于新建卡片，不会重命名已有卡片。可用占位符：{title} 原始标题、{date} 本地日期、{time} 本地时间、{source} 来源标题、{type} 卡片类型。默认 {title} 保持原标题不变。',
      titleTemplatePlaceholder: '{title}',
      baseUrlLabel: '思源 API 地址',
      baseUrlHint: '通常是 http://127.0.0.1:6806（思源 → 设置 → 关于 → API）。',
      tokenLabel: 'API Token（可选）',
      tokenHintOff: '思源开启鉴权时填写；在思源「设置 → 关于」复制 API Token。留空则不携带鉴权。',
      tokenHintOn: 'Token 已保存在本机；留空保持不变，输入新值可替换。',
      tokenPlaceholderOff: '留空则不携带鉴权',
      tokenPlaceholderOn: '已保存，留空保持不变',
      clearToken: '清除已保存的 Token',
      tokenCleared: '已清除保存的 Token',
      tokenClearedHint: '如果思源开启了鉴权，请重新填写 Token 并保存；否则可以继续检查连接。',
      saveButton: '保存并检查连接',
      savingButton: '正在保存并检查…',
      checkButton: '检查连接',
      checkingButton: '正在检查…',
      loading: '正在读取设置…',
      loadFailed: '读取设置失败',
      retry: '重试',
      saveFailed: '保存失败',
      checkFailed: '已保存，但连接思源失败',
      connectionFailed: '连接思源失败',
      checkRequestFailed: '检查连接失败',
      checkRequestFailedAfterSave: '已保存，但暂时无法完成连接检查',
      clientNetworkError: '无法连接 DSH 的插件设置服务。请确认「思源卡片笔记」已启用。',
      requestFailed: '请求失败',
      connected: '连接成功',
      connectedWithArea: '默认存放区域已就绪',
      connectedNoArea: '已连接思源',
      connectedBadArea: '已连接思源，但默认存放区域不可用',
      candidatesLabel: '候选文档',
      destinationLabel: '默认区域',
      notebookLabel: '笔记本',
      versionLabel: '思源版本',
      noDestinationNote: '尚未设置默认存放区域；仍可在聊天里每次指定目标文档。',
      pbDestinationNotFound: '未找到这个文档。请检查完整标题，或改用文档 ID / 以 / 开头的 hpath。',
      pbAmbiguous: '找到了多篇同名文档。请改填文档 ID，或在聊天里说明要放到哪一个。',
      pbNotebookUnavailable: '目标文档所在的笔记本已关闭或不可用，请先在思源中打开它。',
      footer: '保存后立即生效，无需重启 DSH。聊天时也可以临时指定其他文档，例如：「把这张卡片放到《读书笔记》下面」。',
      unknownError: '未知错误',
    }

    const en = {
      heading: 'Card storage settings',
      intro: 'With a default storage area set, a card request in chat can omit the destination. You can still specify a different document each time.',
      defaultLabel: 'Default storage area',
      defaultHint: 'Optional. Use the parent document’s exact, unique title; an hpath starting with /; or the full document ID (right-click a document in SiYuan to copy it). If titles repeat, use the ID.',
      defaultPlaceholder: 'e.g. 卡片笔记',
      titleTemplateLabel: 'Card title template',
      titleTemplateHint: 'Used only for new cards; existing cards are never renamed. Placeholders: {title} original title, {date} local date, {time} local time, {source} source title, {type} card type. The default {title} keeps the original title.',
      titleTemplatePlaceholder: '{title}',
      baseUrlLabel: 'SiYuan API URL',
      baseUrlHint: 'Usually http://127.0.0.1:6806 (SiYuan → Settings → About → API).',
      tokenLabel: 'API token (optional)',
      tokenHintOff: 'Fill this when SiYuan requires authentication; copy the API token from SiYuan → Settings → About. Leave blank to send no token.',
      tokenHintOn: 'A token is saved locally. Leave this blank to keep it; enter a new value to replace it.',
      tokenPlaceholderOff: 'Blank sends no token',
      tokenPlaceholderOn: 'Saved; leave blank to keep it',
      clearToken: 'Clear saved token',
      tokenCleared: 'Saved token cleared',
      tokenClearedHint: 'If SiYuan requires authentication, enter a token and save again; otherwise you can check the connection.',
      saveButton: 'Save and check connection',
      savingButton: 'Saving and checking…',
      checkButton: 'Check connection',
      checkingButton: 'Checking…',
      loading: 'Loading settings…',
      loadFailed: 'Could not load settings',
      retry: 'Retry',
      saveFailed: 'Save failed',
      checkFailed: 'Saved, but the SiYuan connection check failed',
      connectionFailed: 'Could not connect to SiYuan',
      checkRequestFailed: 'Connection check failed',
      checkRequestFailedAfterSave: 'Saved, but the connection check could not finish',
      clientNetworkError: 'Could not reach the DSH plugin settings service. Check that SiYuan card notes is enabled.',
      requestFailed: 'Request failed',
      connected: 'Connected',
      connectedWithArea: 'Default storage area is ready',
      connectedNoArea: 'Connected to SiYuan',
      connectedBadArea: 'Connected to SiYuan, but the default storage area is unavailable',
      candidatesLabel: 'Candidate documents',
      destinationLabel: 'Default area',
      notebookLabel: 'Notebook',
      versionLabel: 'SiYuan version',
      noDestinationNote: 'No default storage area is set. You can still name a destination document in each request.',
      pbDestinationNotFound: 'No matching document was found. Check the exact title, or use the document ID or an hpath starting with /.',
      pbAmbiguous: 'Several documents share that title. Use the document ID, or clarify which one you mean in chat.',
      pbNotebookUnavailable: 'The notebook containing the destination is closed or unavailable. Open it in SiYuan first.',
      footer: 'Changes take effect immediately; no DSH restart is needed. In chat you can still name another document for one card, for example “put this card under Reading notes”.',
      unknownError: 'Unknown error',
    }

    const STYLES = [
      '.siyuan-notes-settings{display:flex;flex-direction:column;gap:14px;padding:16px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-sizing:border-box;min-width:0}',
      '.siyuan-notes-settings *{box-sizing:border-box}',
      '.siyuan-notes-settings__title{margin:0;font-size:15px;font-weight:600;line-height:1.4}',
      '.siyuan-notes-settings__intro{margin:0;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary)}',
      '.siyuan-notes-settings__field{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.siyuan-notes-settings__label{font-size:13px;font-weight:600;line-height:1.4}',
      '.siyuan-notes-settings__input{width:100%;min-width:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5}',
      '.siyuan-notes-settings__input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.siyuan-notes-settings__hint{margin:0;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.siyuan-notes-settings__actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.siyuan-notes-settings__primary{padding:8px 14px;border:1px solid var(--dsw-alias-brand-primary);border-radius:8px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:13px;font-weight:600;line-height:1.4;cursor:pointer}',
      '.siyuan-notes-settings__primary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.siyuan-notes-settings__primary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.siyuan-notes-settings__primary:disabled{opacity:.55;cursor:default}',
      '.siyuan-notes-settings__secondary{padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.4;cursor:pointer}',
      '.siyuan-notes-settings__secondary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.siyuan-notes-settings__secondary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.siyuan-notes-settings__secondary:disabled{opacity:.55;cursor:default}',
      '.siyuan-notes-settings__linkButton{align-self:flex-start;padding:0;border:0;border-radius:2px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.6;text-decoration:underline;cursor:pointer}',
      '.siyuan-notes-settings__linkButton:hover:not(:disabled){color:var(--dsw-alias-label-primary)}',
      '.siyuan-notes-settings__linkButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.siyuan-notes-settings__linkButton:disabled{opacity:.55;cursor:default}',
      '.siyuan-notes-settings__notice{padding:10px 12px;border-left:3px solid var(--dsw-alias-brand-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:1.65;min-width:0}',
      '.siyuan-notes-settings__notice--success{border-left-color:var(--dsw-alias-state-success-primary)}',
      '.siyuan-notes-settings__notice--warning{border-left-color:var(--dsw-alias-state-warn-primary)}',
      '.siyuan-notes-settings__notice--error{border-left-color:var(--dsw-alias-state-error-primary)}',
      '.siyuan-notes-settings__noticeTitle{font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.siyuan-notes-settings__noticeText{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
      '.siyuan-notes-settings__status{font-size:13px;color:var(--dsw-alias-label-secondary)}',
    ].join('')

    async function post(action, payload, signal) {
      let response
      try {
        response = await fetch(`${API_BASE}/${action}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            [CLIENT_HEADER]: '1',
          },
          body: JSON.stringify(payload || {}),
          signal,
        })
      } catch (error) {
        if (error && error.name === 'AbortError') throw error
        const failure = new Error('clientNetworkError')
        failure.code = 'clientNetworkError'
        throw failure
      }
      let data = null
      try { data = await response.json() } catch {}
      if (!response.ok || !data || data.ok !== true) {
        const problem = data && data.error ? data.error : null
        const failure = new Error(problem && problem.message ? problem.message : 'requestFailed')
        failure.code = problem && problem.code ? problem.code : 'requestFailed'
        failure.status = response.status
        throw failure
      }
      return data
    }

    function describeError(t, error) {
      if (error && error.code === 'clientNetworkError') return t('clientNetworkError')
      if (error && error.code === 'requestFailed') return `${t('requestFailed')} (HTTP ${error.status ?? '?'})`
      return error instanceof Error ? error.message : String(error)
    }

    function Field(props) {
      return h('div', { className: 'siyuan-notes-settings__field' },
        h('label', { className: 'siyuan-notes-settings__label', htmlFor: props.id }, props.label),
        h('input', {
          id: props.id,
          className: 'siyuan-notes-settings__input',
          type: props.type || 'text',
          value: props.value,
          onChange: (event) => props.onChange(event.target.value),
          placeholder: props.placeholder,
          autoComplete: 'off',
          spellCheck: false,
          disabled: props.disabled,
          'aria-describedby': props.hintId,
        }),
        h('p', { className: 'siyuan-notes-settings__hint', id: props.hintId }, props.hint),
        props.extra || null,
      )
    }

    function Notice(props) {
      const notice = props.notice
      if (!notice) return null
      const modifier = notice.kind === 'success'
        ? ' siyuan-notes-settings__notice--success'
        : notice.kind === 'warning'
          ? ' siyuan-notes-settings__notice--warning'
          : notice.kind === 'error'
            ? ' siyuan-notes-settings__notice--error'
            : ''
      return h('div', {
        className: `siyuan-notes-settings__notice${modifier}`,
        ref: props.nodeRef,
        role: notice.kind === 'error' ? 'alert' : 'status',
        'aria-live': notice.kind === 'error' ? 'assertive' : 'polite',
      },
        h('div', { className: 'siyuan-notes-settings__noticeTitle' }, notice.title),
        notice.version ? h('div', { className: 'siyuan-notes-settings__noticeText' }, `${props.t('versionLabel')}: ${notice.version}`) : null,
        notice.area ? h('div', { className: 'siyuan-notes-settings__noticeText' },
          `${props.t('destinationLabel')}: ${notice.area.title} · ${notice.area.hpath} · ${props.t('notebookLabel')}: ${notice.area.notebook || notice.area.notebook_id}`,
        ) : null,
        notice.text ? h('div', { className: 'siyuan-notes-settings__noticeText' }, notice.text) : null,
        notice.candidates && notice.candidates.length > 0
          ? h('div', { className: 'siyuan-notes-settings__noticeText' },
              `${props.t('candidatesLabel')}: ${notice.candidates.map((item) => `${item.title} (${item.notebook} · ${item.id})`).join('; ')}`,
            )
          : null,
      )
    }

    function friendlyProblem(t, problem) {
      if (problem.code === 'destination_not_found') return t('pbDestinationNotFound')
      if (problem.code === 'destination_ambiguous') return t('pbAmbiguous')
      if (problem.code === 'notebook_unavailable') return t('pbNotebookUnavailable')
      return problem.message || t('unknownError')
    }

    function checkNotice(t, check, saved = false) {
      if (!check || check.connected !== true) {
        return {
          kind: 'error',
          title: saved ? t('checkFailed') : t('connectionFailed'),
          text: check && check.error && check.error.message ? check.error.message : t('unknownError'),
        }
      }
      if (check.default_area) {
        return {
          kind: 'success',
          title: `${t('connected')} · ${t('connectedWithArea')}`,
          version: check.version,
          area: check.default_area,
        }
      }
      const problem = check.default_problem || {}
      if (problem.code === 'no_destination') {
        return {
          kind: 'info',
          title: `${t('connectedNoArea')} (${check.version})`,
          text: t('noDestinationNote'),
        }
      }
      return {
        kind: 'warning',
        title: `${t('connectedBadArea')} (${check.version})`,
        text: friendlyProblem(t, problem),
        candidates: problem.candidates || null,
      }
    }

    function NotesSettingsCard(props) {
      const t = props.t
      const [phase, setPhase] = useState('loading')
      const [loadError, setLoadError] = useState('')
      const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:6806')
      const [apiToken, setApiToken] = useState('')
      const [hasToken, setHasToken] = useState(false)
      const [defaultDestination, setDefaultDestination] = useState('')
      const [titleTemplate, setTitleTemplate] = useState('{title}')
      const [saving, setSaving] = useState(false)
      const [checking, setChecking] = useState(false)
      const [clearing, setClearing] = useState(false)
      const [notice, setNotice] = useState(null)
      const mounted = useRef(true)
      const noticeRef = useRef(null)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const load = useCallback(async (signal) => {
        setPhase('loading')
        setLoadError('')
        try {
          const data = await post('config/get', {}, signal)
          if (!mounted.current) return
          const config = data.config || {}
          setBaseUrl(config.baseUrl || 'http://127.0.0.1:6806')
          setDefaultDestination(config.defaultDestination || '')
          setTitleTemplate(config.titleTemplate || '{title}')
          setHasToken(config.hasToken === true)
          setApiToken('')
          setPhase('ready')
        } catch (error) {
          if (error && error.name === 'AbortError') return
          if (!mounted.current) return
          setLoadError(describeError(t, error))
          setPhase('error')
        }
      }, [])

      useEffect(() => {
        const controller = new AbortController()
        load(controller.signal)
        return () => controller.abort()
      }, [load])

      useEffect(() => {
        if (notice && noticeRef.current && typeof noticeRef.current.scrollIntoView === 'function') {
          noticeRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      }, [notice])

      const saveAndCheck = async (event) => {
        event.preventDefault()
        if (saving || checking || clearing || phase !== 'ready') return
        setSaving(true)
        setNotice(null)
        let saved
        try {
          const payload = {
            baseUrl: baseUrl.trim(),
            defaultDestination: defaultDestination.trim(),
            titleTemplate: titleTemplate.trim(),
          }
          if (apiToken.trim().length > 0) payload.apiToken = apiToken.trim()
          saved = await post('config/save', payload)
        } catch (error) {
          if (mounted.current) {
            setNotice({
              kind: 'error',
              title: t('saveFailed'),
              text: describeError(t, error),
            })
            setSaving(false)
          }
          return
        }
        if (mounted.current) {
          const config = saved.config || {}
          setBaseUrl(config.baseUrl || '')
          setDefaultDestination(config.defaultDestination || '')
          setTitleTemplate(config.titleTemplate || '{title}')
          setHasToken(config.hasToken === true)
          setApiToken('')
        }
        try {
          const checked = await post('check', {})
          if (mounted.current) setNotice(checkNotice(t, checked.check, true))
        } catch (error) {
          if (mounted.current) {
            setNotice({
              kind: 'error',
              title: t('checkRequestFailedAfterSave'),
              text: describeError(t, error),
            })
          }
        }
        if (mounted.current) setSaving(false)
      }

      const checkOnly = async () => {
        if (saving || checking || clearing || phase !== 'ready') return
        setChecking(true)
        setNotice(null)
        try {
          const checked = await post('check', {})
          if (mounted.current) setNotice(checkNotice(t, checked.check, false))
        } catch (error) {
          if (mounted.current) {
            setNotice({
              kind: 'error',
              title: t('checkRequestFailed'),
              text: describeError(t, error),
            })
          }
        }
        if (mounted.current) setChecking(false)
      }

      const clearSavedToken = async () => {
        if (saving || checking || clearing || phase !== 'ready') return
        setClearing(true)
        setNotice(null)
        try {
          const saved = await post('config/save', { clearToken: true })
          if (mounted.current) {
            const config = saved.config || {}
            setHasToken(config.hasToken === true)
            setApiToken('')
            setNotice({ kind: 'info', title: t('tokenCleared'), text: t('tokenClearedHint') })
          }
        } catch (error) {
          if (mounted.current) {
            setNotice({
              kind: 'error',
              title: t('saveFailed'),
              text: describeError(t, error),
            })
          }
        }
        if (mounted.current) setClearing(false)
      }

      if (phase === 'loading') {
        return h(React.Fragment, null,
          h('style', null, STYLES),
          h('section', { className: 'siyuan-notes-settings', 'aria-busy': true },
            h('h3', { className: 'siyuan-notes-settings__title' }, t('heading')),
            h('p', { className: 'siyuan-notes-settings__status', role: 'status' }, t('loading')),
          ),
        )
      }

      if (phase === 'error') {
        return h(React.Fragment, null,
          h('style', null, STYLES),
          h('section', { className: 'siyuan-notes-settings' },
            h('h3', { className: 'siyuan-notes-settings__title' }, t('heading')),
            h('div', { className: 'siyuan-notes-settings__notice siyuan-notes-settings__notice--error', role: 'alert' },
              h('div', { className: 'siyuan-notes-settings__noticeTitle' }, t('loadFailed')),
              h('div', { className: 'siyuan-notes-settings__noticeText' }, loadError),
            ),
            h('div', { className: 'siyuan-notes-settings__actions' },
              h('button', {
                type: 'button',
                className: 'siyuan-notes-settings__primary',
                onClick: () => load(),
              }, t('retry')),
            ),
          ),
        )
      }

      const disabled = saving || checking || clearing
      return h(React.Fragment, null,
        h('style', null, STYLES),
        h('section', { className: 'siyuan-notes-settings', 'aria-labelledby': 'siyuan-notes-settings-title' },
          h('h3', { className: 'siyuan-notes-settings__title', id: 'siyuan-notes-settings-title' }, t('heading')),
          h('p', { className: 'siyuan-notes-settings__intro' }, t('intro')),
          h('form', { onSubmit: saveAndCheck, noValidate: true, style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
            h(Field, {
              id: 'siyuan-notes-default-destination',
              hintId: 'siyuan-notes-default-destination-hint',
              label: t('defaultLabel'),
              hint: t('defaultHint'),
              value: defaultDestination,
              onChange: (value) => { setDefaultDestination(value); setNotice(null) },
              placeholder: t('defaultPlaceholder'),
              disabled,
            }),
            h(Field, {
              id: 'siyuan-notes-base-url',
              hintId: 'siyuan-notes-base-url-hint',
              label: t('baseUrlLabel'),
              hint: t('baseUrlHint'),
              value: baseUrl,
              onChange: (value) => { setBaseUrl(value); setNotice(null) },
              placeholder: 'http://127.0.0.1:6806',
              disabled,
            }),
            h(Field, {
              id: 'siyuan-notes-title-template',
              hintId: 'siyuan-notes-title-template-hint',
              label: t('titleTemplateLabel'),
              hint: t('titleTemplateHint'),
              value: titleTemplate,
              onChange: (value) => { setTitleTemplate(value); setNotice(null) },
              placeholder: t('titleTemplatePlaceholder'),
              disabled,
            }),
            h(Field, {
              id: 'siyuan-notes-api-token',
              hintId: 'siyuan-notes-api-token-hint',
              label: t('tokenLabel'),
              hint: hasToken ? t('tokenHintOn') : t('tokenHintOff'),
              type: 'password',
              value: apiToken,
              onChange: (value) => { setApiToken(value); setNotice(null) },
              placeholder: hasToken ? t('tokenPlaceholderOn') : t('tokenPlaceholderOff'),
              disabled,
              extra: hasToken ? h('button', {
                type: 'button',
                className: 'siyuan-notes-settings__linkButton',
                disabled,
                onClick: clearSavedToken,
              }, t('clearToken')) : null,
            }),
            h('div', { className: 'siyuan-notes-settings__actions' },
              h('button', {
                type: 'submit',
                className: 'siyuan-notes-settings__primary',
                disabled,
                'aria-busy': saving,
              }, saving ? t('savingButton') : t('saveButton')),
              h('button', {
                type: 'button',
                className: 'siyuan-notes-settings__secondary',
                disabled,
                'aria-busy': checking,
                onClick: checkOnly,
              }, checking ? t('checkingButton') : t('checkButton')),
            ),
          ),
          h(Notice, { notice, t, nodeRef: noticeRef }),
          h('p', { className: 'siyuan-notes-settings__hint' }, t('footer')),
        ),
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'siyuan-card-notes: locale dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PACKAGE,
        locale: NS,
        inject: () => ({ t }),
      }, (owner = {}) => {
        if (owner.view === 'summary') return null
        return h(NotesSettingsCard, { ...owner, t: owner.t || t })
      }))
    }

    return { name: 'siyuan-card-notes', inject: ['slots', 'locale'], apply }
  },
})
