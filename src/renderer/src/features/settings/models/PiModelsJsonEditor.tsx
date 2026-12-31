import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type {
  PiCustomModelCompat,
  PiCustomModelEntry,
  PiCustomProviderEntry,
  PiModelsJsonView
} from '../../../../../shared/pi-custom'
import { useI18n } from '../../../i18n'
import { Code2, FolderOpen, Pencil, Plus, RefreshCw, ShieldCheck, SlidersHorizontal, Trash2 } from '../../../ui/icons'
import { Button, Input, SettingsCard } from '../coss/kit'
import '../capabilities/pi-custom.css'
import '../capabilities/pi-mcp-editor.css'

const API_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const

interface KvRow {
  key: string
  value: string
  masked?: boolean
}

interface ProviderDraft {
  isNew: boolean
  id: string
  baseUrl: string
  api: string
  apiKey: string
  keepExistingKey: boolean
  hasLiteralKey: boolean
  headers: KvRow[]
  models: PiCustomModelEntry[]
}

function emptyDraft(): ProviderDraft {
  return {
    isNew: true,
    id: '',
    baseUrl: 'https://api.example.com/v1',
    api: 'openai-completions',
    apiKey: '',
    keepExistingKey: false,
    hasLiteralKey: false,
    headers: [],
    models: [{ id: '', name: '', reasoning: false, contextWindow: 128000, maxTokens: 16384 }]
  }
}

function draftFromProvider(p: PiCustomProviderEntry): ProviderDraft {
  return {
    isNew: false,
    id: p.id,
    baseUrl: p.baseUrl,
    api: p.api ?? 'openai-completions',
    apiKey: p.apiKeyRef ?? '',
    keepExistingKey: Boolean(p.hasLiteralKey),
    hasLiteralKey: Boolean(p.hasLiteralKey),
    headers: [
      ...Object.entries(p.headers ?? {}).map(([key, value]) => ({ key, value })),
      ...(p.maskedHeaders ?? []).map((key) => ({ key, value: '', masked: true }))
    ],
    models: p.models.length > 0 ? p.models.map((m) => ({ ...m, compat: m.compat ? { ...m.compat } : undefined })) : [{ id: '' }]
  }
}

export function PiModelsJsonEditor(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const [view, setView] = useState<PiModelsJsonView | null>(null)
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [editMode, setEditMode] = useState<'form' | 'json'>('form')
  const [jsonText, setJsonText] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const next = await window.yan.piCustom.readModelsJson()
      setView(next)
      if (!next.ok && next.error) setError(next.error)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const openEditor = (next: ProviderDraft): void => {
    setDraft(next)
    setEditMode('form')
    setError('')
    setNotice('')
  }

  const switchMode = (nextMode: 'form' | 'json'): void => {
    if (!draft) return
    setError('')
    if (nextMode === 'json') {
      const headers = Object.fromEntries(
        draft.headers.filter((h) => h.key.trim() && (!h.masked || h.value.trim())).map((h) => [h.key.trim(), h.value])
      )
      const obj = {
        baseUrl: draft.baseUrl,
        api: draft.api,
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        models: draft.models
      }
      setJsonText(JSON.stringify(obj, null, 2))
      setEditMode('json')
      return
    }
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>
      const parsedHeaders = parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
        ? Object.entries(parsed.headers as Record<string, string>).map(([key, value]) => ({ key, value: String(value) }))
        : []
      const overridden = new Set(parsedHeaders.map((h) => h.key.trim().toLowerCase()))
      const keptMasked = draft.headers.filter((h) => h.masked && !h.value.trim() && !overridden.has(h.key.trim().toLowerCase()))
      setDraft({
        ...draft,
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : draft.baseUrl,
        api: typeof parsed.api === 'string' ? parsed.api : draft.api,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : draft.apiKey,
        headers: [...parsedHeaders, ...keptMasked],
        models: Array.isArray(parsed.models) ? (parsed.models as PiCustomModelEntry[]) : draft.models
      })
      setEditMode('form')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid JSON')
    }
  }

  const saveDraft = async (): Promise<void> => {
    if (!draft) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      let target = draft
      if (editMode === 'json') {
        const parsed = JSON.parse(jsonText) as Record<string, unknown>
        const parsedHeaders = parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
          ? Object.entries(parsed.headers as Record<string, string>).map(([key, value]) => ({ key, value: String(value) }))
          : []
        const overridden = new Set(parsedHeaders.map((h) => h.key.trim().toLowerCase()))
        const keptMasked = draft.headers.filter((h) => h.masked && !h.value.trim() && !overridden.has(h.key.trim().toLowerCase()))
        target = {
          ...draft,
          baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : draft.baseUrl,
          api: typeof parsed.api === 'string' ? parsed.api : draft.api,
          apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
          headers: [...parsedHeaders, ...keptMasked],
          models: Array.isArray(parsed.models) ? (parsed.models as PiCustomModelEntry[]) : []
        }
      }
      const keepExistingHeaders = target.headers
        .filter((h) => h.masked && !h.value.trim() && h.key.trim())
        .map((h) => h.key.trim())
      const headers = Object.fromEntries(
        target.headers.filter((h) => h.key.trim() && (!h.masked || h.value.trim())).map((h) => [h.key.trim(), h.value])
      )
      const res = await window.yan.piCustom.saveCustomProvider({
        id: target.id.trim(),
        baseUrl: target.baseUrl.trim(),
        api: target.api,
        ...(target.apiKey.trim() ? { apiKey: target.apiKey.trim() } : {}),
        keepExistingKey: target.keepExistingKey && !target.apiKey.trim(),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(keepExistingHeaders.length ? { keepExistingHeaders } : {}),
        models: target.models
      })
      if (!res.ok) setError(res.error ?? 'Save failed')
      else {
        setNotice(res.message ?? (en ? 'Saved.' : '已保存。'))
        setDraft(null)
        await load()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const removeProvider = async (id: string): Promise<void> => {
    setError('')
    setNotice('')
    const res = await window.yan.piCustom.removeCustomProvider(id)
    if (!res.ok) setError(res.error ?? 'Remove failed')
    else {
      setNotice(res.message ?? '')
      if (draft?.id === id) setDraft(null)
      await load()
    }
  }

  const toggleCompat = (idx: number, key: keyof PiCustomModelCompat): void => {
    if (!draft) return
    setDraft({
      ...draft,
      models: draft.models.map((m, i) => {
        if (i !== idx) return m
        const cur = m.compat?.[key]
        const nextCompat: PiCustomModelCompat = { ...(m.compat ?? {}) }
        if (cur === true) nextCompat[key] = false
        else if (cur === false) delete nextCompat[key]
        else nextCompat[key] = true
        return { ...m, compat: Object.keys(nextCompat).length ? nextCompat : undefined }
      })
    })
  }

  return (
    <SettingsCard
      title={en ? 'pi Native models.json Advanced Editor' : 'pi 原生 models.json 高级定制'}
      description={en
        ? 'Configure custom providers, dynamic headers (${ENV} / !command), context windows, and protocol compat flags.'
        : '直接编辑 pi 原生 models.json：支持自定义 Headers（${ENV} / !command）、上下文窗口与模型协议 compat 能力位。'}
      settingId="models-pi-json-editor"
    >
      <div className="pi-custom-body" data-testid="pi-models-json-editor">
        <div className="pi-mcp-editor-head">
          <span
            className="pi-custom-row-sub font-mono min-w-0 flex-1"
            title={view?.path ?? '~/.inkstone/pi-agent/models.json'}
          >
            {view?.path ?? '~/.inkstone/pi-agent/models.json'}
          </span>
          <div className="pi-custom-row-actions">
            <Button variant="ghost" size="xs" loading={loading} onClick={() => void load()}>
              <RefreshCw className="size-3" />
            </Button>
            {view?.path ? (
              <Button variant="ghost" size="xs" onClick={() => void window.yan.piCustom.openPath(view.path)}>
                <FolderOpen className="size-3" /> {en ? 'Open' : '打开'}
              </Button>
            ) : null}
            <Button variant="outline" size="xs" onClick={() => openEditor(emptyDraft())} data-testid="pi-models-add-provider">
              <Plus className="size-3" /> {en ? 'Add Provider' : '新增 Provider'}
            </Button>
          </div>
        </div>

        {notice ? <div className="pi-mcp-note" data-tone="ok">{notice}</div> : null}
        {error && !draft ? <div className="pi-mcp-note" data-tone="err">{error}</div> : null}

        {view && view.providers.length === 0 && !draft ? (
          <div className="pi-custom-row-sub">
            {en ? 'No custom providers in models.json yet.' : 'models.json 中暂无自定义 Provider，点右上角「新增 Provider」即可创建。'}
          </div>
        ) : (
          <div className="pi-custom-list">
            {(view?.providers ?? []).map((p) => (
              <div key={p.id} className="pi-custom-row" data-testid={`pi-models-provider-${p.id}`}>
                <div className="pi-custom-row-main">
                  <div className="pi-custom-row-title">
                    <span className="font-mono">{p.id}</span>
                    {p.api ? <span className="pi-layer-tag">{p.api}</span> : null}
                    <span className="pi-layer-tag">{p.models.length} {en ? 'models' : '个模型'}</span>
                    {p.headers || p.maskedHeaders?.length ? <span className="pi-layer-tag" data-tone="accent">Headers</span> : null}
                    {p.apiKeyRef ? (
                      <span className="pi-layer-tag" data-tone="ok">{p.apiKeyRef}</span>
                    ) : p.hasLiteralKey ? (
                      <span className="pi-layer-tag">{en ? 'Key set (hidden)' : '已设密钥（已掩码）'}</span>
                    ) : null}
                  </div>
                  <div className="pi-custom-row-sub font-mono">{p.baseUrl}</div>
                </div>
                <div className="pi-custom-row-actions">
                  <Button variant="ghost" size="icon-sm" aria-label={en ? 'Edit provider' : '编辑 Provider'} onClick={() => openEditor(draftFromProvider(p))} data-testid={`pi-models-edit-${p.id}`}>
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={en ? 'Remove provider' : '移除 Provider'} onClick={() => void removeProvider(p.id)}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {draft ? (
          <div className="pi-mcp-editor" data-testid="pi-models-provider-form">
            <div className="pi-mcp-editor-head">
              <div className="pi-mcp-editor-tabs" role="tablist">
                <button type="button" className="pi-mcp-tab" data-active={editMode === 'form' ? '1' : '0'} onClick={() => (editMode !== 'form' ? switchMode('form') : undefined)}>
                  <SlidersHorizontal className="size-3" /> {en ? 'Form' : '表单'}
                </button>
                <button type="button" className="pi-mcp-tab" data-active={editMode === 'json' ? '1' : '0'} onClick={() => (editMode !== 'json' ? switchMode('json') : undefined)}>
                  <Code2 className="size-3" /> JSON
                </button>
              </div>
              <span className="pi-custom-row-sub">
                {draft.isNew ? (en ? 'New Provider' : '新增 Provider') : `${en ? 'Editing' : '正在编辑'}: ${draft.id}`}
              </span>
            </div>

            {draft.isNew ? (
              <div className="pi-mcp-field">
                <label className="pi-mcp-label">Provider ID</label>
                <Input size="sm" value={draft.id} onValueChange={(v) => setDraft({ ...draft, id: v })} placeholder="my-gateway" className="font-mono" data-testid="pi-models-provider-id" />
              </div>
            ) : null}

            {editMode === 'json' ? (
              <textarea
                className="pi-mcp-textarea pi-mcp-textarea--json"
                rows={12}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                spellCheck={false}
              />
            ) : (
              <div className="pi-mcp-stack">
                <div className="pi-mcp-row-2">
                  <div className="pi-mcp-field">
                    <label className="pi-mcp-label">baseUrl</label>
                    <Input size="sm" value={draft.baseUrl} onValueChange={(v) => setDraft({ ...draft, baseUrl: v })} className="font-mono" />
                  </div>
                  <div className="pi-mcp-field">
                    <label className="pi-mcp-label">{en ? 'Protocol (api)' : '协议类型 (api)'}</label>
                    <select className="pi-mcp-select" value={draft.api} onChange={(e) => setDraft({ ...draft, api: e.target.value })}>
                      {API_PROTOCOLS.map((proto) => <option key={proto} value={proto}>{proto}</option>)}
                    </select>
                  </div>
                </div>

                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">
                    {en ? 'apiKey (recommend ${ENV_VAR} or !command)' : 'apiKey（推荐填 ${ENV_VAR} 或 !command，不存明文）'}
                  </label>
                  <Input
                    size="sm"
                    value={draft.apiKey}
                    onValueChange={(v) => setDraft({ ...draft, apiKey: v, keepExistingKey: !v.trim() && draft.hasLiteralKey })}
                    placeholder={draft.hasLiteralKey ? (en ? 'Leave empty to keep existing key' : '留空保留原有密钥；填 ${ENV} 可改为引用') : '${MY_GATEWAY_KEY}'}
                    className="font-mono"
                  />
                </div>

                <div className="pi-mcp-field">
                  <div className="pi-mcp-field-head">
                    <label className="pi-mcp-label">{en ? 'Custom HTTP Headers (${ENV} / !command supported)' : '自定义请求头 headers（支持 ${ENV} / !command）'}</label>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setDraft({ ...draft, headers: [...draft.headers, { key: '', value: '' }] })}>
                      <Plus className="size-3" /> {en ? 'Add Header' : '添加 Header'}
                    </Button>
                  </div>
                  {draft.headers.map((h, i) => (
                    <div key={i} className="pi-mcp-kv-row">
                      <Input size="sm" value={h.key} onValueChange={(v) => setDraft({ ...draft, headers: draft.headers.map((r, j) => (j === i ? { ...r, key: v, masked: r.masked && v === r.key } : r)) })} placeholder="X-Custom-Header" className="font-mono" />
                      <Input size="sm" value={h.value} onValueChange={(v) => setDraft({ ...draft, headers: draft.headers.map((r, j) => (j === i ? { ...r, value: v } : r)) })} placeholder="${HEADER_VALUE}" className="font-mono" />
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={en ? 'Remove header' : '移除请求头'} onClick={() => setDraft({ ...draft, headers: draft.headers.filter((_, j) => j !== i) })}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>

                <div className="pi-mcp-subcard">
                  <div className="pi-mcp-field-head">
                    <label className="pi-mcp-label">{en ? 'Models & Compat Flags' : '模型列表与协议兼容位（compat）'}</label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setDraft({ ...draft, models: [...draft.models, { id: '', contextWindow: 128000, maxTokens: 16384 }] })}
                    >
                      <Plus className="size-3" /> {en ? 'Add Model' : '添加模型'}
                    </Button>
                  </div>
                  <div className="pi-mcp-hint">
                    <ShieldCheck className="size-3.5" />
                    <span>{en ? 'Click any compat chip to cycle: unset → true → false.' : '点击下方 compat 标签循环切换：默认 → 开启(true) → 关闭(false)，用于适配中转站协议差异。'}</span>
                  </div>
                  {draft.models.map((m, idx) => (
                    <div key={idx} className="pi-mcp-subcard">
                      <div className="pi-mcp-row-2">
                        <Input size="sm" value={m.id} onValueChange={(v) => setDraft({ ...draft, models: draft.models.map((x, j) => (j === idx ? { ...x, id: v } : x)) })} placeholder="model-id" className="font-mono" />
                        <Input size="sm" value={m.name ?? ''} onValueChange={(v) => setDraft({ ...draft, models: draft.models.map((x, j) => (j === idx ? { ...x, name: v || undefined } : x)) })} placeholder={en ? 'Display name (optional)' : '显示名称（可选）'} />
                      </div>
                      <div className="pi-mcp-row-2">
                        <Input size="sm" value={m.contextWindow ? String(m.contextWindow) : ''} onValueChange={(v) => setDraft({ ...draft, models: draft.models.map((x, j) => (j === idx ? { ...x, contextWindow: Number(v) || undefined } : x)) })} placeholder="contextWindow (128000)" className="font-mono" />
                        <Input size="sm" value={m.maxTokens ? String(m.maxTokens) : ''} onValueChange={(v) => setDraft({ ...draft, models: draft.models.map((x, j) => (j === idx ? { ...x, maxTokens: Number(v) || undefined } : x)) })} placeholder="maxTokens (16384)" className="font-mono" />
                      </div>
                      <div className="pi-mcp-presets">
                        <button
                          type="button"
                          className="pi-mcp-preset-chip"
                          onClick={() => setDraft({ ...draft, models: draft.models.map((x, j) => (j === idx ? { ...x, reasoning: !x.reasoning } : x)) })}
                        >
                          reasoning: {m.reasoning ? 'true' : 'false'}
                        </button>
                        {(['supportsDeveloperRole', 'supportsStore', 'supportsReasoningEffort', 'supportsOpenAIGrammarTools', 'sendSessionAffinityHeaders'] as const).map((ck) => {
                          const val = m.compat?.[ck]
                          return (
                            <button key={ck} type="button" className="pi-mcp-preset-chip" onClick={() => toggleCompat(idx, ck)}>
                              {ck}: {val === undefined ? 'auto' : String(val)}
                            </button>
                          )
                        })}
                        {draft.models.length > 1 ? (
                          <Button type="button" variant="ghost" size="xs" onClick={() => setDraft({ ...draft, models: draft.models.filter((_, j) => j !== idx) })}>
                            <Trash2 className="size-3" />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {error ? <div className="pi-mcp-note" data-tone="err">{error}</div> : null}

            <div className="pi-mcp-editor-foot">
              <Button type="button" variant="ghost" size="sm" disabled={saving} data-esc-cancel="" onClick={() => setDraft(null)}>
                {en ? 'Cancel' : '取消'}
              </Button>
              <Button type="button" size="sm" loading={saving} disabled={saving} onClick={() => void saveDraft()} data-testid="pi-models-save-provider">
                {en ? 'Save to models.json' : '保存到 models.json'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </SettingsCard>
  )
}
