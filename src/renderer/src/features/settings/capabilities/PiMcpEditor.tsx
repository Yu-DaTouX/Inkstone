import { useMemo, useState, type ReactElement } from 'react'
import {
  PI_MCP_EXPOSURES,
  PI_MCP_STATELESS_PROTOCOL,
  validatePiMcpConfig,
  validatePiMcpOverride,
  type PiMcpExposure,
  type PiMcpOAuthConfig,
  type PiMcpProjectOverride,
  type PiMcpServerConfig
} from '../../../../../shared/mcp-native'
import type { McpSettingsScope } from '../../../../../shared/mcp-settings'
import { Code2, Plus, ShieldCheck, SlidersHorizontal, Trash2 } from '../../../ui/icons'
import { Button } from '../../../ui-coss/button'
import { Input } from '../../../ui-coss/input'
import { parseMcpPaste } from './mcp-paste'
import './pi-mcp-editor.css'

interface KvPair {
  key: string
  value: string
}

interface ToolRule {
  pattern: string
  exposure: PiMcpExposure
}

type AuthMode = 'none' | 'oauth' | 'headers' | 'provider'

export interface PiMcpEditorProps {
  lang: string
  mode: 'add' | 'edit' | 'override'
  initialName?: string
  initialConfig?: PiMcpServerConfig
  initialOverride?: PiMcpProjectOverride
  initialScope?: McpSettingsScope
  canChooseScope?: boolean
  projectLabel?: string
  busy?: boolean
  submitLabel?: string
  onSubmit: (payload: {
    name: string
    scope: McpSettingsScope
    config?: PiMcpServerConfig
    overridePatch?: PiMcpProjectOverride
  }) => Promise<void>
  onCancel?: () => void
}

function pairsFromRecord(rec?: Record<string, string>): KvPair[] {
  if (!rec) return []
  return Object.entries(rec).map(([key, value]) => ({ key, value }))
}

function recordFromPairs(pairs: readonly KvPair[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const row of pairs) {
    const k = row.key.trim()
    if (k) out[k] = row.value
  }
  return Object.keys(out).length ? out : undefined
}

function rulesFromToolExposure(rec?: Record<string, PiMcpExposure>): ToolRule[] {
  if (!rec) return []
  return Object.entries(rec).map(([pattern, exposure]) => ({ pattern, exposure }))
}

function toolExposureFromRules(rules: readonly ToolRule[]): Record<string, PiMcpExposure> | undefined {
  const out: Record<string, PiMcpExposure> = {}
  for (const r of rules) {
    const k = r.pattern.trim()
    if (k) out[k] = r.exposure
  }
  return Object.keys(out).length ? out : undefined
}

function inferAuthMode(cfg?: PiMcpServerConfig): AuthMode {
  if (!cfg || !cfg.url) return 'none'
  if (cfg.oauth) return 'oauth'
  if (cfg.auth?.provider) return 'provider'
  if (cfg.headers && Object.keys(cfg.headers).length > 0) return 'headers'
  return 'none'
}

function exposureLabel(exp: PiMcpExposure, en: boolean): string {
  switch (exp) {
    case 'codemode': return en ? 'codemode (low token)' : 'codemode（省 Token）'
    case 'deferred': return en ? 'deferred (tool_search)' : 'deferred（按需检索）'
    case 'direct': return en ? 'direct (always in ctx)' : 'direct（直接暴露）'
    case 'hidden': return en ? 'hidden (blocked)' : 'hidden（隐藏屏蔽）'
  }
}

export function PiMcpEditor({
  lang,
  mode,
  initialName = '',
  initialConfig,
  initialOverride,
  initialScope = 'global',
  canChooseScope = false,
  projectLabel,
  busy = false,
  submitLabel,
  onSubmit,
  onCancel
}: PiMcpEditorProps): ReactElement {
  const en = lang === 'en-US'
  const [view, setView] = useState<'form' | 'json'>('form')
  const [name, setName] = useState(initialName)
  const [scope, setScope] = useState<McpSettingsScope>(initialScope)

  // Full config state (add / edit)
  const [transport, setTransport] = useState<'stdio' | 'http'>(initialConfig?.url ? 'http' : 'stdio')
  const [command, setCommand] = useState(initialConfig?.command ?? '')
  const [argsText, setArgsText] = useState((initialConfig?.args ?? []).join('\n'))
  const [cwd, setCwd] = useState(initialConfig?.cwd ?? '')
  const [envPairs, setEnvPairs] = useState<KvPair[]>(() => pairsFromRecord(initialConfig?.env))

  const [url, setUrl] = useState(initialConfig?.url ?? '')
  const [protocol, setProtocol] = useState(initialConfig?.protocol ?? 'auto')
  const [authMode, setAuthMode] = useState<AuthMode>(() => inferAuthMode(initialConfig))
  const [headerPairs, setHeaderPairs] = useState<KvPair[]>(() => pairsFromRecord(initialConfig?.headers))
  const [authProvider, setAuthProvider] = useState(initialConfig?.auth?.provider ?? '')

  // OAuth 2.1 fields
  const [oauthReg, setOauthReg] = useState<'auto' | 'dcr' | 'cimd'>(initialConfig?.oauth?.clientRegistration ?? 'auto')
  const [oauthScope, setOauthScope] = useState(initialConfig?.oauth?.scope ?? '')
  const [oauthClientId, setOauthClientId] = useState(initialConfig?.oauth?.clientId ?? '')
  const [oauthClientSecret, setOauthClientSecret] = useState(initialConfig?.oauth?.clientSecret ?? '')
  const [oauthCallbackPort, setOauthCallbackPort] = useState(initialConfig?.oauth?.callbackPort ? String(initialConfig.oauth.callbackPort) : '')
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState(initialConfig?.oauth?.callbackUrl ?? '')
  const [oauthMetadataUrl, setOauthMetadataUrl] = useState(initialConfig?.oauth?.authServerMetadataUrl ?? '')

  // Exposure & general
  const [exposure, setExposure] = useState<PiMcpExposure | ''>(
    mode === 'override' ? (initialOverride?.exposure ?? '') : (initialConfig?.exposure ?? 'codemode')
  )
  const [toolRules, setToolRules] = useState<ToolRule[]>(() =>
    rulesFromToolExposure(mode === 'override' ? initialOverride?.toolExposure : initialConfig?.toolExposure)
  )
  const [timeoutSec, setTimeoutSec] = useState(initialConfig?.timeout ? String(initialConfig.timeout) : '')
  const [description, setDescription] = useState(initialConfig?.description ?? '')

  // Paste & JSON mode state
  const [pasting, setPasting] = useState(false)
  const [pasteBox, setPasteBox] = useState('')
  const [pasteNote, setPasteNote] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [error, setError] = useState('')

  const buildConfigFromForm = (): PiMcpServerConfig => {
    const out: PiMcpServerConfig = {}
    if (transport === 'http') {
      out.url = url.trim()
      if (protocol && protocol !== 'auto') out.protocol = protocol
      if (authMode === 'headers') {
        const headers = recordFromPairs(headerPairs)
        if (headers) out.headers = headers
      } else if (authMode === 'oauth') {
        const oauth: PiMcpOAuthConfig = { clientRegistration: oauthReg }
        if (oauthScope.trim()) oauth.scope = oauthScope.trim()
        if (oauthClientId.trim()) oauth.clientId = oauthClientId.trim()
        if (oauthClientSecret.trim()) oauth.clientSecret = oauthClientSecret.trim()
        if (oauthCallbackPort.trim()) oauth.callbackPort = Number(oauthCallbackPort.trim())
        if (oauthCallbackUrl.trim()) oauth.callbackUrl = oauthCallbackUrl.trim()
        if (oauthMetadataUrl.trim()) oauth.authServerMetadataUrl = oauthMetadataUrl.trim()
        out.oauth = oauth
      } else if (authMode === 'provider' && authProvider.trim()) {
        out.auth = { provider: authProvider.trim() }
      }
    } else {
      out.command = command.trim()
      const args = argsText.split(/\r?\n/).filter((line) => line.length > 0)
      if (args.length > 0) out.args = args
      if (cwd.trim()) out.cwd = cwd.trim()
      const env = recordFromPairs(envPairs)
      if (env) out.env = env
    }
    if (exposure && exposure !== 'codemode') out.exposure = exposure
    const toolExp = toolExposureFromRules(toolRules)
    if (toolExp) out.toolExposure = toolExp
    if (timeoutSec.trim()) out.timeout = Number(timeoutSec.trim())
    if (description.trim()) out.description = description.trim()
    return out
  }

  const buildOverrideFromForm = (): PiMcpProjectOverride => {
    const patch: PiMcpProjectOverride = {}
    if (initialOverride?.enabled !== undefined) patch.enabled = initialOverride.enabled
    if (exposure) patch.exposure = exposure
    const toolExp = toolExposureFromRules(toolRules)
    if (toolExp) patch.toolExposure = toolExp
    return patch
  }

  const applyConfigToForm = (cfg: PiMcpServerConfig): void => {
    if (cfg.url) {
      setTransport('http')
      setUrl(cfg.url)
      setProtocol(cfg.protocol ?? 'auto')
      const nextAuth = inferAuthMode(cfg)
      setAuthMode(nextAuth)
      setHeaderPairs(pairsFromRecord(cfg.headers))
      setAuthProvider(cfg.auth?.provider ?? '')
      setOauthReg(cfg.oauth?.clientRegistration ?? 'auto')
      setOauthScope(cfg.oauth?.scope ?? '')
      setOauthClientId(cfg.oauth?.clientId ?? '')
      setOauthClientSecret(cfg.oauth?.clientSecret ?? '')
      setOauthCallbackPort(cfg.oauth?.callbackPort ? String(cfg.oauth.callbackPort) : '')
      setOauthCallbackUrl(cfg.oauth?.callbackUrl ?? '')
      setOauthMetadataUrl(cfg.oauth?.authServerMetadataUrl ?? '')
    } else {
      setTransport('stdio')
      setCommand(cfg.command ?? '')
      setArgsText((cfg.args ?? []).join('\n'))
      setCwd(cfg.cwd ?? '')
      setEnvPairs(pairsFromRecord(cfg.env))
    }
    setExposure(cfg.exposure ?? 'codemode')
    setToolRules(rulesFromToolExposure(cfg.toolExposure))
    setTimeoutSec(cfg.timeout ? String(cfg.timeout) : '')
    setDescription(cfg.description ?? '')
  }

  const switchView = (next: 'form' | 'json'): void => {
    setError('')
    if (next === 'json') {
      const payload = mode === 'override' ? buildOverrideFromForm() : buildConfigFromForm()
      setJsonText(JSON.stringify(payload, null, 2))
      setView('json')
      return
    }
    try {
      const parsed: unknown = JSON.parse(jsonText)
      if (mode === 'override') {
        const res = validatePiMcpOverride(parsed)
        if (!res.ok) { setError(res.error); return }
        setExposure(res.patch.exposure ?? '')
        setToolRules(rulesFromToolExposure(res.patch.toolExposure))
      } else {
        const res = validatePiMcpConfig(parsed)
        if (!res.ok) { setError(res.error); return }
        applyConfigToForm(res.config)
      }
      setView('form')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (en ? 'Invalid JSON' : 'JSON 格式有误'))
    }
  }

  const jsonValidation = useMemo(() => {
    if (view !== 'json') return null
    try {
      const parsed: unknown = JSON.parse(jsonText)
      return mode === 'override' ? validatePiMcpOverride(parsed) : validatePiMcpConfig(parsed)
    } catch (cause) {
      return { ok: false as const, error: cause instanceof Error ? cause.message : (en ? 'Invalid JSON' : 'JSON 格式有误') }
    }
  }, [view, jsonText, mode, en])

  const fillPaste = (raw: string): boolean => {
    const parsed = parseMcpPaste(raw)
    if (!parsed) return false
    if (parsed.name && mode === 'add') setName(parsed.name)
    applyConfigToForm({
      ...(parsed.transport === 'remote'
        ? {
            url: parsed.url,
            ...(parsed.headers ? { headers: parsed.headers } : {}),
            ...(parsed.oauth ? { oauth: parsed.oauth } : {}),
            ...(parsed.auth ? { auth: parsed.auth } : {}),
            ...(parsed.protocol ? { protocol: parsed.protocol } : {})
          }
        : {
            command: parsed.command,
            args: parsed.args,
            ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
            ...(Object.keys(parsed.env).length ? { env: parsed.env } : {})
          }),
      ...(parsed.exposure ? { exposure: parsed.exposure } : {}),
      ...(parsed.toolExposure ? { toolExposure: parsed.toolExposure } : {}),
      ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
      ...(parsed.description ? { description: parsed.description } : {})
    })
    const label = parsed.name || parsed.command || parsed.url
    setPasteNote(
      en
        ? (parsed.count > 1 ? `Filled "${label}" (${parsed.count} servers found).` : `Filled "${label}" with pi-native fields.`)
        : (parsed.count > 1 ? `配置含 ${parsed.count} 个服务，已按 pi 原生格式填入「${label}」。` : `已按 pi 原生格式填入「${label}」（含 headers / oauth / exposure）。`)
    )
    setPasting(false)
    setError('')
    return true
  }

  const triggerPaste = (): void => {
    setPasteNote('')
    void navigator.clipboard.readText().then((clip) => { if (!fillPaste(clip)) setPasting(true) }).catch(() => setPasting(true))
  }

  const handleSubmit = async (): Promise<void> => {
    setError('')
    const cleanName = name.trim()
    if (mode === 'add' && !/^[A-Za-z0-9_-]{1,100}$/.test(cleanName)) {
      setError(en ? 'Server name may only contain letters, digits, _ and -' : '服务名只能包含字母、数字、下划线（_）和连字符（-）')
      return
    }
    if (mode === 'override') {
      let patch: PiMcpProjectOverride
      if (view === 'json') {
        try {
          const res = validatePiMcpOverride(JSON.parse(jsonText))
          if (!res.ok) { setError(res.error); return }
          patch = res.patch
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Invalid JSON')
          return
        }
      } else {
        const res = validatePiMcpOverride(buildOverrideFromForm())
        if (!res.ok) { setError(res.error); return }
        patch = res.patch
      }
      await onSubmit({ name: cleanName, scope: 'project', overridePatch: patch })
      return
    }

    let config: PiMcpServerConfig
    if (view === 'json') {
      try {
        const res = validatePiMcpConfig(JSON.parse(jsonText))
        if (!res.ok) { setError(res.error); return }
        config = res.config
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Invalid JSON')
        return
      }
    } else {
      const res = validatePiMcpConfig(buildConfigFromForm())
      if (!res.ok) { setError(res.error); return }
      config = res.config
    }
    await onSubmit({ name: cleanName, scope, config })
  }

  const addToolPreset = (pattern: string, exp: PiMcpExposure): void => {
    setToolRules((prev) => (prev.some((r) => r.pattern === pattern) ? prev : [...prev, { pattern, exposure: exp }]))
  }

  return (
    <div className="pi-mcp-editor" data-testid="pi-mcp-editor">
      <div className="pi-mcp-editor-head">
        <div className="pi-mcp-editor-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'form'}
            className="pi-mcp-tab"
            data-active={view === 'form' ? '1' : '0'}
            onClick={() => (view !== 'form' ? switchView('form') : undefined)}
            data-testid="pi-mcp-view-form"
          >
            <SlidersHorizontal className="size-3" />
            <span>{en ? 'Visual Form' : '可视化表单'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'json'}
            className="pi-mcp-tab"
            data-active={view === 'json' ? '1' : '0'}
            onClick={() => (view !== 'json' ? switchView('json') : undefined)}
            data-testid="pi-mcp-view-json"
          >
            <Code2 className="size-3" />
            <span>{en ? 'pi JSON Source' : 'pi 原生 JSON'}</span>
          </button>
        </div>

        {mode === 'add' ? (
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={triggerPaste} data-testid="mcp-paste">
            {en ? 'Paste JSON' : '粘贴配置'}
          </Button>
        ) : null}
      </div>

      {pasteNote ? <div className="pi-mcp-note" data-tone="ok" data-testid="mcp-paste-note">{pasteNote}</div> : null}

      {pasting ? (
        <div className="pi-mcp-field">
          <label className="pi-mcp-label">{en ? 'Paste mcpServers JSON snippet' : '粘贴 mcpServers JSON 配置片段'}</label>
          <textarea
            className="pi-mcp-textarea"
            rows={4}
            value={pasteBox}
            onChange={(e) => {
              setPasteBox(e.target.value)
              if (fillPaste(e.target.value)) setPasteBox('')
            }}
            placeholder={'{\n  "mcpServers": {\n    "my-server": { "url": "https://...", "exposure": "codemode" }\n  }\n}'}
            data-testid="mcp-paste-box"
          />
        </div>
      ) : null}

      {mode === 'add' ? (
        <div className="pi-mcp-row-2">
          <div className="pi-mcp-field">
            <label className="pi-mcp-label">{en ? 'Server Name (pi native ID)' : '服务名（pi 原生 ID，支持多账号如 notion-work）'}</label>
            <Input
              size="sm"
              value={name}
              onValueChange={setName}
              disabled={busy}
              placeholder="github-work"
              data-testid="pi-mcp-name"
            />
          </div>
          {canChooseScope ? (
            <div className="pi-mcp-field">
              <label className="pi-mcp-label">{en ? 'Scope' : '写入位置'}</label>
              <div className="pi-mcp-seg">
                <button type="button" className="pi-mcp-seg-btn" data-active={scope === 'global' ? '1' : '0'} onClick={() => setScope('global')}>
                  {en ? 'Global (~/.inkstone/pi-agent/mcp.json)' : '全局 mcp.json'}
                </button>
                <button type="button" className="pi-mcp-seg-btn" data-active={scope === 'project' ? '1' : '0'} onClick={() => setScope('project')}>
                  {projectLabel ? `${en ? 'Project' : '项目'} (${projectLabel})` : (en ? 'Project .pi/mcp.json' : '当前项目 .pi/mcp.json')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {view === 'json' ? (
        <div className="pi-mcp-field">
          <label className="pi-mcp-label">
            {mode === 'override'
              ? (en ? 'Project override patch in .pi/mcp.json (only enabled / exposure / toolExposure)' : '项目 .pi/mcp.json 轻量覆写补丁（仅覆盖 enabled / exposure / toolExposure）')
              : (en ? 'Native entry in pi mcp.json (supports ${ENV} and !command)' : 'pi 原生 mcp.json 服务节点（支持 ${ENV} 环境变量与 !command 动态求值）')}
          </label>
          <textarea
            className="pi-mcp-textarea pi-mcp-textarea--json"
            rows={12}
            value={jsonText}
            onChange={(e) => { setJsonText(e.target.value); setError('') }}
            spellCheck={false}
            data-testid="pi-mcp-json-input"
          />
          {jsonValidation ? (
            <div className="pi-mcp-note" data-tone={jsonValidation.ok ? 'ok' : 'err'} data-testid="pi-mcp-json-status">
              {jsonValidation.ok
                ? (en ? 'Valid pi 1.12.0 native schema.' : '符合 pi 1.12.0 原生 Schema 规范。')
                : jsonValidation.error}
            </div>
          ) : null}
        </div>
      ) : mode === 'override' ? (
        <div className="pi-mcp-stack">
          <div className="pi-mcp-hint">
            <ShieldCheck className="size-3.5" />
            <span>
              {en
                ? 'Lightweight project override: writes only exposure/toolExposure overrides into .pi/mcp.json without duplicating global credentials or endpoints.'
                : '项目级轻量覆写：仅向当前项目 .pi/mcp.json 写入暴露策略覆写，不复制全局连接与凭据。'}
            </span>
          </div>

          <div className="pi-mcp-field">
            <label className="pi-mcp-label">{en ? 'Project Default Exposure' : '本项目默认工具暴露策略（exposure）'}</label>
            <div className="pi-mcp-seg">
              <button type="button" className="pi-mcp-seg-btn" data-active={exposure === '' ? '1' : '0'} onClick={() => setExposure('')}>
                {en ? 'Inherit global' : '继承全局'}
              </button>
              {PI_MCP_EXPOSURES.map((item) => (
                <button key={item} type="button" className="pi-mcp-seg-btn" data-active={exposure === item ? '1' : '0'} onClick={() => setExposure(item)}>
                  {item}
                </button>
              ))}
            </div>
          </div>

          <ToolExposureSection lang={lang} rules={toolRules} onChange={setToolRules} onPreset={addToolPreset} />
        </div>
      ) : (
        <div className="pi-mcp-stack">
          {/* 连接方式 */}
          <div className="pi-mcp-field">
            <label className="pi-mcp-label">{en ? 'Transport' : '传输协议'}</label>
            <div className="pi-mcp-seg">
              <button type="button" className="pi-mcp-seg-btn" data-active={transport === 'stdio' ? '1' : '0'} onClick={() => setTransport('stdio')}>
                {en ? 'Local stdio command' : '本地 stdio 进程'}
              </button>
              <button type="button" className="pi-mcp-seg-btn" data-active={transport === 'http' ? '1' : '0'} onClick={() => setTransport('http')}>
                {en ? 'Remote Streamable HTTP' : '远程 Streamable HTTP'}
              </button>
            </div>
          </div>

          {transport === 'stdio' ? (
            <>
              <div className="pi-mcp-row-2">
                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">{en ? 'Command' : '启动命令（command）'}</label>
                  <Input size="sm" value={command} onValueChange={setCommand} disabled={busy} placeholder="npx" className="font-mono" data-testid="pi-mcp-command" />
                </div>
                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">{en ? 'Working directory (cwd, optional)' : '工作目录（cwd，可选）'}</label>
                  <Input size="sm" value={cwd} onValueChange={setCwd} disabled={busy} placeholder="./" className="font-mono" />
                </div>
              </div>
              <div className="pi-mcp-field">
                <label className="pi-mcp-label">{en ? 'Arguments (one per line)' : '启动参数（args，每行一个）'}</label>
                <textarea className="pi-mcp-textarea" rows={3} value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder={'-y\n@scope/mcp-server'} disabled={busy} />
              </div>
              <KvSection
                title={en ? 'Environment variables (env)' : '环境变量（env）'}
                hint={en ? 'Use ${ENV_VAR} or !command (e.g. !gh auth token) to avoid plaintext secrets.' : '支持 ${ENV_VAR} 引用环境变量或 !command（如 !gh auth token）动态取值，无需明文保存密钥。'}
                keyPlaceholder="API_KEY"
                valuePlaceholder="${MY_API_KEY}"
                pairs={envPairs}
                onChange={setEnvPairs}
                addLabel={en ? 'Add env var' : '添加变量'}
              />
            </>
          ) : (
            <>
              <div className="pi-mcp-row-2">
                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">{en ? 'Streamable HTTP URL' : '远程服务地址（Streamable HTTP URL）'}</label>
                  <Input size="sm" value={url} onValueChange={setUrl} disabled={busy} placeholder="https://mcp.example.com/mcp" className="font-mono" data-testid="pi-mcp-url" />
                </div>
                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">{en ? 'Protocol' : '协议模式（protocol）'}</label>
                  <div className="pi-mcp-seg">
                    <button type="button" className="pi-mcp-seg-btn" data-active={protocol === 'auto' ? '1' : '0'} onClick={() => setProtocol('auto')}>auto</button>
                    <button type="button" className="pi-mcp-seg-btn" data-active={protocol === PI_MCP_STATELESS_PROTOCOL ? '1' : '0'} onClick={() => setProtocol(PI_MCP_STATELESS_PROTOCOL)}>
                      {en ? `stateless (${PI_MCP_STATELESS_PROTOCOL})` : `无状态 (${PI_MCP_STATELESS_PROTOCOL})`}
                    </button>
                  </div>
                </div>
              </div>

              {/* 零明文三选一认证 */}
              <div className="pi-mcp-field">
                <label className="pi-mcp-label">{en ? 'Authentication' : '认证方式（零明文密钥）'}</label>
                <div className="pi-mcp-seg">
                  {([
                    ['none', en ? 'None' : '免认证'],
                    ['oauth', 'OAuth 2.1'],
                    ['headers', en ? 'Headers' : '自定义 Headers'],
                    ['provider', en ? 'pi Auth' : '复用 pi 凭据']
                  ] as const).map(([key, label]) => (
                    <button key={key} type="button" className="pi-mcp-seg-btn" data-active={authMode === key ? '1' : '0'} onClick={() => setAuthMode(key)} data-testid={`pi-mcp-auth-${key}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {authMode === 'oauth' ? (
                <div className="pi-mcp-subcard">
                  <div className="pi-mcp-hint">
                    <ShieldCheck className="size-3.5" />
                    <span>
                      {en
                        ? 'pi natively handles OAuth 2.1 browser sign-in and token refresh per server name (great for multi-account isolation).'
                        : 'pi 原生按服务名独立管理 OAuth 2.1 浏览器登录与令牌刷新，多账号只需起不同服务名即可自动隔离。'}
                    </span>
                  </div>
                  <div className="pi-mcp-row-2">
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">clientRegistration</label>
                      <div className="pi-mcp-seg">
                        {(['auto', 'dcr', 'cimd'] as const).map((reg) => (
                          <button key={reg} type="button" className="pi-mcp-seg-btn" data-active={oauthReg === reg ? '1' : '0'} onClick={() => setOauthReg(reg)}>
                            {reg}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">{en ? 'Scope (optional)' : '授权范围 scope（可选）'}</label>
                      <Input size="sm" value={oauthScope} onValueChange={setOauthScope} placeholder="read write" />
                    </div>
                  </div>
                  <div className="pi-mcp-row-2">
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">clientId ({en ? 'optional' : '可选'})</label>
                      <Input size="sm" value={oauthClientId} onValueChange={setOauthClientId} disabled={oauthReg === 'cimd'} placeholder={oauthReg === 'cimd' ? (en ? 'Not available in cimd mode' : 'cimd 模式不可设') : ''} />
                    </div>
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">clientSecret ({en ? 'use ${ENV} or !cmd' : '建议 ${ENV} 或 !cmd'})</label>
                      <Input size="sm" value={oauthClientSecret} onValueChange={setOauthClientSecret} placeholder="${OAUTH_CLIENT_SECRET}" />
                    </div>
                  </div>
                  <div className="pi-mcp-row-2">
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">callbackPort ({en ? 'optional' : '可选'})</label>
                      <Input size="sm" value={oauthCallbackPort} onValueChange={setOauthCallbackPort} placeholder="8787" />
                    </div>
                    <div className="pi-mcp-field">
                      <label className="pi-mcp-label">callbackUrl ({en ? 'optional' : '可选'})</label>
                      <Input size="sm" value={oauthCallbackUrl} onValueChange={setOauthCallbackUrl} placeholder="http://127.0.0.1:8787/callback" />
                    </div>
                  </div>
                  <div className="pi-mcp-field">
                    <label className="pi-mcp-label">authServerMetadataUrl ({en ? 'optional' : '可选'})</label>
                    <Input size="sm" value={oauthMetadataUrl} onValueChange={setOauthMetadataUrl} placeholder="https://auth.example.com/.well-known/oauth-authorization-server" />
                  </div>
                </div>
              ) : null}

              {authMode === 'headers' ? (
                <KvSection
                  title={en ? 'HTTP Headers' : '自定义 HTTP 请求头（headers）'}
                  hint={en ? 'Supports ${ENV_VAR} and !command (e.g. Bearer !gh auth token) so secrets stay out of mcp.json.' : '支持 ${ENV_VAR} 与 !command（例如 Authorization: Bearer ${TOKEN} 或 !gh auth token），不写明文密钥。'}
                  keyPlaceholder="Authorization"
                  valuePlaceholder="Bearer ${API_TOKEN}"
                  pairs={headerPairs}
                  onChange={setHeaderPairs}
                  addLabel={en ? 'Add header' : '添加 Header'}
                />
              ) : null}

              {authMode === 'provider' ? (
                <div className="pi-mcp-field">
                  <label className="pi-mcp-label">{en ? 'pi auth.json provider name' : '复用 pi auth.json 中的 Provider 名称'}</label>
                  <Input size="sm" value={authProvider} onValueChange={setAuthProvider} placeholder="github / google / anthropic" />
                </div>
              ) : null}
            </>
          )}

          {/* Token 与工具暴露策略 */}
          <div className="pi-mcp-subcard">
            <div className="pi-mcp-field">
              <label className="pi-mcp-label">{en ? 'Default Tool Exposure (pi native token control)' : '默认工具暴露策略（pi 原生省 Token 控制）'}</label>
              <div className="pi-mcp-seg">
                {PI_MCP_EXPOSURES.map((exp) => (
                  <button
                    key={exp}
                    type="button"
                    className="pi-mcp-seg-btn"
                    data-active={exposure === exp ? '1' : '0'}
                    onClick={() => setExposure(exp)}
                    data-testid={`pi-mcp-exposure-${exp}`}
                  >
                    {exposureLabel(exp, en)}
                  </button>
                ))}
              </div>
            </div>

            <ToolExposureSection lang={lang} rules={toolRules} onChange={setToolRules} onPreset={addToolPreset} />

            <div className="pi-mcp-row-2">
              <div className="pi-mcp-field">
                <label className="pi-mcp-label">{en ? 'Description (for codemode / tool_search)' : '一句话说明（description，供按需检索识别）'}</label>
                <Input size="sm" value={description} onValueChange={setDescription} placeholder={en ? 'Optional summary...' : '可选，简述此 MCP 用途…'} />
              </div>
              <div className="pi-mcp-field">
                <label className="pi-mcp-label">{en ? 'Timeout (seconds, optional)' : '调用超时（timeout 秒，可选）'}</label>
                <Input size="sm" value={timeoutSec} onValueChange={setTimeoutSec} placeholder="60" />
              </div>
            </div>
          </div>
        </div>
      )}

      {error ? <div className="pi-mcp-note" data-tone="err" data-testid="pi-mcp-error">{error}</div> : null}

      <div className="pi-mcp-editor-foot">
        {onCancel ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} data-esc-cancel="" onClick={onCancel}>
            {en ? 'Cancel' : '取消'}
          </Button>
        ) : null}
        <Button type="button" size="sm" loading={busy} disabled={busy} onClick={() => void handleSubmit()} data-testid="pi-mcp-save">
          {submitLabel ?? (mode === 'override'
            ? (en ? 'Save Project Override' : '保存项目覆写')
            : mode === 'edit'
              ? (en ? 'Save Changes' : '保存修改')
              : (en ? 'Save to pi mcp.json' : '保存到 pi 原生 mcp.json'))}
        </Button>
      </div>
    </div>
  )
}

function KvSection({
  title,
  hint,
  keyPlaceholder,
  valuePlaceholder,
  pairs,
  onChange,
  addLabel
}: {
  title: string
  hint: string
  keyPlaceholder: string
  valuePlaceholder: string
  pairs: KvPair[]
  onChange: (next: KvPair[]) => void
  addLabel: string
}): ReactElement {
  return (
    <div className="pi-mcp-field">
      <div className="pi-mcp-field-head">
        <label className="pi-mcp-label">{title}</label>
        <Button type="button" variant="ghost" size="xs" onClick={() => onChange([...pairs, { key: '', value: '' }])}>
          <Plus className="size-3" /> {addLabel}
        </Button>
      </div>
      <div className="pi-mcp-hint-inline">{hint}</div>
      {pairs.map((pair, idx) => (
        <div key={idx} className="pi-mcp-kv-row">
          <Input
            size="sm"
            value={pair.key}
            onValueChange={(v) => onChange(pairs.map((p, i) => (i === idx ? { ...p, key: v } : p)))}
            placeholder={keyPlaceholder}
            className="font-mono"
          />
          <Input
            size="sm"
            value={pair.value}
            onValueChange={(v) => onChange(pairs.map((p, i) => (i === idx ? { ...p, value: v } : p)))}
            placeholder={valuePlaceholder}
            className="font-mono"
          />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={addLabel.startsWith('Add') ? 'Remove' : '移除'} onClick={() => onChange(pairs.filter((_, i) => i !== idx))}>
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ))}
    </div>
  )
}

function ToolExposureSection({
  lang,
  rules,
  onChange,
  onPreset
}: {
  lang: string
  rules: ToolRule[]
  onChange: (next: ToolRule[]) => void
  onPreset: (pattern: string, exp: PiMcpExposure) => void
}): ReactElement {
  const en = lang === 'en-US'
  return (
    <div className="pi-mcp-field">
      <div className="pi-mcp-field-head">
        <label className="pi-mcp-label">{en ? 'Per-tool Exposure Rules (toolExposure, supports * wildcards)' : '工具级精细暴露规则（toolExposure，支持 * 通配符）'}</label>
        <Button type="button" variant="ghost" size="xs" onClick={() => onChange([...rules, { pattern: '', exposure: 'hidden' }])} data-testid="pi-mcp-add-tool-rule">
          <Plus className="size-3" /> {en ? 'Add rule' : '添加规则'}
        </Button>
      </div>
      <div className="pi-mcp-presets">
        <button type="button" className="pi-mcp-preset-chip" onClick={() => onPreset('delete_*', 'hidden')}>
          {en ? '+ Hide delete_*' : '+ 屏蔽 delete_*'}
        </button>
        <button type="button" className="pi-mcp-preset-chip" onClick={() => onPreset('write_*', 'hidden')}>
          {en ? '+ Hide write_*' : '+ 屏蔽 write_*'}
        </button>
        <button type="button" className="pi-mcp-preset-chip" onClick={() => onPreset('get_*', 'direct')}>
          {en ? '+ Direct get_*' : '+ 直出 get_*'}
        </button>
      </div>
      {rules.map((rule, idx) => (
        <div key={idx} className="pi-mcp-rule-row">
          <Input
            size="sm"
            value={rule.pattern}
            onValueChange={(v) => onChange(rules.map((r, i) => (i === idx ? { ...r, pattern: v } : r)))}
            placeholder="delete_* / get_issue"
            className="font-mono"
          />
          <select
            className="pi-mcp-select"
            value={rule.exposure}
            onChange={(e) => onChange(rules.map((r, i) => (i === idx ? { ...r, exposure: e.target.value as PiMcpExposure } : r)))}
          >
            {PI_MCP_EXPOSURES.map((exp) => (
              <option key={exp} value={exp}>{exp}</option>
            ))}
          </select>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={en ? 'Remove rule' : '移除规则'} onClick={() => onChange(rules.filter((_, i) => i !== idx))}>
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ))}
    </div>
  )
}
