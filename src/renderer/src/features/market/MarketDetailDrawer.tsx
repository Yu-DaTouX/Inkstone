import { useEffect, useState, type ReactElement } from 'react'
import type { MarketItem } from '../../../../shared/market'
import type { PiMcpServerConfig } from '../../../../shared/mcp-native'
import type { PiCompatReport } from '../../../../shared/pi-package-compat'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Languages,
  Plus,
  RefreshCw,
  SendHorizontal,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users
} from '../../ui/icons'
import { Button } from '../../ui-coss/button'
import { Input } from '../../ui-coss/input'
import { useStore } from '../../state/store'
import { useUiV3 } from '../../state/ui-v3'
import { notifyMcpSettingsChanged, reloadCurrentMcp } from '../../state/mcp-settings'
import { PiMcpEditor } from '../settings/capabilities/PiMcpEditor'
import { PiPackageTrimmer } from '../settings/capabilities/PiPackageTrimmer'
import { compatBadgeTone, marketText } from './market-text'
import { launchAiInstall } from './ai-install'
import { MarketItemIcon } from './MarketItemIcon'
import { MarketRowItem } from './MarketRowItem'
import { needsChineseTranslation, useMarketTranslation } from './market-translate'

export interface MarketDetailDrawerProps {
  lang: string
  item: MarketItem
  cwd: string
  autoTranslate?: boolean
  relatedItems?: MarketItem[]
  onSelectRelated?: (id: string) => void
  onClose: () => void
  onChanged: () => Promise<void>
}

export function MarketDetailDrawer({
  lang,
  item,
  cwd,
  autoTranslate = false,
  relatedItems = [],
  onSelectRelated,
  onClose,
  onChanged
}: MarketDetailDrawerProps): ReactElement {
  const txt = marketText(lang)
  const [busy, setBusy] = useState('')
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [scope, setScope] = useState<'global' | 'project'>(item.scope === 'project' ? 'project' : 'global')
  const [compat, setCompat] = useState<PiCompatReport | undefined>(item.compat)
  const [accountAlias, setAccountAlias] = useState('')
  const [mcpSettings, setMcpSettings] = useState<Record<string, string>>({})
  const [customEditor, setCustomEditor] = useState<{
    mode: 'add' | 'edit'
    name: string
    scope: 'global' | 'project'
    config: PiMcpServerConfig
  } | null>(null)
  const [canReloadSession, setCanReloadSession] = useState(false)
  const [trMode, setTrMode] = useState<'bilingual' | 'translated' | 'original'>(() => (autoTranslate ? 'bilingual' : 'original'))
  const translatable = lang !== 'en-US' && needsChineseTranslation(item.desc)
  const descTr = useMarketTranslation(item.desc, translatable && trMode !== 'original', { priority: 10 })

  useEffect(() => {
    setCompat(item.compat)
    setNotice(null)
    setCopied(false)
    setAccountAlias('')
    setMcpSettings({})
    setCustomEditor(null)
    setCanReloadSession(false)
    setScope(item.scope === 'project' ? 'project' : 'global')
    setTrMode(autoTranslate ? 'bilingual' : 'original')
  }, [item.id, item.compat, item.scope, autoTranslate])

  const inspectPi = async (): Promise<void> => {
    if (item.actionTarget.type !== 'pi-package') return
    setBusy('inspect')
    setNotice(null)
    try {
      const res = await window.yan.market.inspectPi(item.actionTarget.source, cwd)
      if (res.ok && res.compat) {
        const inspectedVersion = res.compat.inspectedVersion
        if (item.origin === 'npm-pi' && item.version && inspectedVersion && inspectedVersion !== item.version) {
          setNotice({ kind: 'err', text: lang === 'en-US'
            ? `Installed version ${inspectedVersion} differs from ${item.version}. The listed result was not replaced.`
            : `本机版本 ${inspectedVersion} 与列表版本 ${item.version} 不同，已保留列表版本的检查结果。` })
        } else {
          setCompat(res.compat)
        }
      } else if (res.error) setNotice({ kind: 'err', text: res.error })
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const applyAdapt = async (): Promise<void> => {
    if (item.actionTarget.type !== 'pi-package' || !compat?.recommendedFilter) return
    setBusy('adapt')
    setNotice(null)
    try {
      const res = await window.yan.market.adaptPi({
        source: item.actionTarget.source,
        local: scope === 'project',
        cwd,
        filter: compat.recommendedFilter
      })
      if (res.ok) {
        setNotice({ kind: 'ok', text: res.message ?? txt.applyCompat })
        await onChanged()
      } else {
        setNotice({ kind: 'err', text: res.error ?? 'Failed' })
      }
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const handlePrimaryAction = async (mode: 'install' | 'remove'): Promise<void> => {
    setBusy(mode)
    setNotice(null)
    try {
      const target = item.actionTarget
      if (target.type === 'bundled') {
        const res = await window.yan.plugins.action(target.id, mode === 'remove' ? 'remove' : 'install')
        if (!res.ok) throw new Error(res.error ?? 'Action failed')
        setNotice({ kind: 'ok', text: mode === 'remove' ? txt.remove : txt.installed })
        await onChanged()
        return
      }
      if (target.type === 'minecraft') {
        if (mode === 'remove') {
          const res = await window.yan.packages.minecraft('remove')
          if (!res.ok) throw new Error(res.error ?? 'Action failed')
        } else {
          const status = await window.yan.packages.minecraft('status')
          const releaseKey = status.status?.releaseKey
          if (!status.ok || !releaseKey) throw new Error(status.error ?? 'Could not fetch release info')
          const res = await window.yan.packages.minecraft('install', releaseKey, status.status?.devEnabled === true)
          if (!res.ok) throw new Error(res.error ?? 'Action failed')
        }
        setNotice({ kind: 'ok', text: mode === 'remove' ? txt.remove : txt.installed })
        await onChanged()
        return
      }
      if (target.type === 'export') {
        const res = await window.yan.packages.exportPlugin(target.id)
        if (res.cancelled) return
        if (!res.ok) throw new Error(res.error ?? 'Export failed')
        setNotice({ kind: 'ok', text: res.path ?? txt.exportBtn })
        return
      }
      if (target.type === 'archive') {
        const res = mode === 'remove'
          ? await window.yan.market.removeArchive(target.spec)
          : await window.yan.market.installArchive(target.spec)
        if (!res.ok) throw new Error(res.error ?? 'Archive action failed')
        setNotice({ kind: 'ok', text: res.message ?? (mode === 'remove' ? txt.remove : txt.installed) })
        await onChanged()
        return
      }
      if (target.type === 'pi-package') {
        const res = await window.yan.packages.action({
          kind: mode === 'remove' ? 'remove' : 'install',
          source: target.source,
          local: scope === 'project',
          cwd
        })
        if (!res.ok) throw new Error(res.error ?? 'Package action failed')
        setNotice({ kind: 'ok', text: mode === 'remove' ? txt.remove : (res.output ?? txt.installed) })
        await onChanged()
      }
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const openAdvancedSettings = (): void => {
    const view = item.kind === 'mcp' ? 'mcp' : item.kind === 'skill' ? 'skills' : 'market'
    useStore.getState().openSettings(view)
  }

  const tryPrompt = (prompt: string): void => {
    useUiV3.getState().navigate({ name: 'chat' })
    useStore.getState().injectComposerText(prompt)
    useStore.getState().requestComposerFocus({})
  }

  const handleAiInstall = async (): Promise<void> => {
    setBusy('ai')
    setNotice(null)
    try {
      await launchAiInstall({
        item: { ...item, ...(compat ? { compat } : {}) },
        lang,
        scope,
        cwd,
        ...(accountAlias.trim() ? { accountAlias: accountAlias.trim() } : {}),
        ...(Object.keys(mcpSettings).length ? { mcpSettings } : {})
      })
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const copyEndpoint = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {}
  }

  const openPiMcpEditor = (preset?: { mode: 'add' | 'edit'; name: string; scope: 'global' | 'project'; config: PiMcpServerConfig }): void => {
    if (preset) {
      setCustomEditor(preset)
      return
    }
    if (!mcpSpec) return
    if (customEditor) {
      setCustomEditor(null)
      return
    }
    const cleanAlias = accountAlias.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
    const baseName = mcpSpec.name.replace(/[^A-Za-z0-9_-]+/g, '-')
    const targetName = cleanAlias ? `${baseName}-${cleanAlias}` : baseName
    const envFromFields: Record<string, string> = {}
    for (const [k, v] of Object.entries(mcpSettings)) {
      if (v.trim() && !k.startsWith('-') && k !== 'allowedDir') envFromFields[k] = v.trim()
    }
    const baseArgs = [...(mcpSpec.args ?? [])]
    if (mcpSettings.allowedDir?.trim() && baseArgs[baseArgs.length - 1] === '.') {
      baseArgs[baseArgs.length - 1] = mcpSettings.allowedDir.trim()
    }
    const config: PiMcpServerConfig = mcpSpec.url
      ? {
          url: mcpSpec.url,
          ...(mcpSpec.headers ? { headers: mcpSpec.headers } : {}),
          ...(mcpSpec.oauth ? { oauth: typeof mcpSpec.oauth === 'object' ? mcpSpec.oauth : { clientRegistration: 'auto' } } : {}),
          ...(mcpSpec.defaultExposure ? { exposure: mcpSpec.defaultExposure } : {})
        }
      : {
          command: mcpSpec.command ?? '',
          ...(baseArgs.length ? { args: baseArgs } : {}),
          ...(Object.keys(envFromFields).length ? { env: envFromFields } : {}),
          ...(mcpSpec.defaultExposure ? { exposure: mcpSpec.defaultExposure } : {})
        }
    setCustomEditor({ mode: 'add', name: targetName, scope, config })
  }

  const editDetectedInstance = async (inst: { id: string; scope: 'global' | 'project' }): Promise<void> => {
    try {
      const snap = await window.yan.capabilities.mcpServices()
      const list = inst.scope === 'project' ? snap.projectServices : snap.global
      const hit = list.find((s) => s.backend === 'native' && s.name === inst.id && s.config)
      if (hit?.config) {
        setCustomEditor({ mode: 'edit', name: hit.name, scope: hit.scope, config: hit.config })
      }
    } catch {}
  }

  const handleDirectMcpSave = async (payload: { name: string; scope: 'global' | 'project'; config?: PiMcpServerConfig }): Promise<void> => {
    if (!payload.config) return
    setBusy('direct-mcp')
    setNotice(null)
    try {
      const res = await window.yan.market.installMcp({
        name: payload.name,
        scope: payload.scope,
        config: payload.config,
        update: customEditor?.mode === 'edit'
      })
      if (!res.ok) throw new Error(res.error ?? 'Save failed')
      notifyMcpSettingsChanged()
      setCustomEditor(null)
      setCanReloadSession(Boolean(useStore.getState().session?.sessionId))
      setNotice({ kind: 'ok', text: res.message ?? txt.installed })
      await onChanged()
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const handleReloadCurrentSession = async (): Promise<void> => {
    const sessionId = useStore.getState().session?.sessionId
    if (!sessionId) return
    setBusy('reload')
    try {
      const snap = await window.yan.capabilities.mcpServices()
      await reloadCurrentMcp(sessionId, snap.context)
      setCanReloadSession(false)
      setNotice({
        kind: 'ok',
        text: lang === 'en-US' ? 'Reloaded MCP tools in the current session.' : '已重新加载当前会话的 MCP 工具，聊天记录保留。'
      })
    } catch (error) {
      setNotice({ kind: 'err', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const isVerified = item.trust === 'official' || item.trust === 'curated'
  const canChooseScope = (item.kind === 'pi-package' || item.kind === 'mcp') && !!cwd
  const mcpSpec = item.actionTarget.type === 'mcp' ? item.actionTarget.spec : null
  const supportsMultiAccount = mcpSpec?.supportsMultiAccount === true
  const mcpEndpoint = mcpSpec
    ? (mcpSpec.url ?? [mcpSpec.command, ...(mcpSpec.args ?? [])].filter(Boolean).join(' '))
    : null
  const mcpHost = mcpSpec?.url
    ? (() => { try { return new URL(mcpSpec.url).hostname } catch { return mcpSpec.url } })()
    : null

  return (
    <article className="market-detail-page" aria-label={item.name} data-testid="market-detail-drawer">
      <button type="button" className="market-back-btn" onClick={onClose} data-testid="market-detail-back">
        <ArrowLeft className="size-3.5" />
        <span>{txt.backToMarket}</span>
      </button>

      <header className="market-hero">
        <div className="market-hero-lead">
          <MarketItemIcon item={item} size="lg" />
          <div className="market-hero-titles">
            <div className="market-hero-title-row">
              <h1 className="market-hero-title">{item.name}</h1>
              {isVerified ? <CheckCircle2 className="market-verified-ico size-4" aria-label={txt.trustLabel(item.trust)} /> : null}
              {item.installed ? (
                <span className="market-badge" data-tone="ok">
                  <Check className="size-3" /> {txt.installed}
                </span>
              ) : null}
            </div>
            <div className="market-hero-sub">
              {[
                item.publisher ? txt.providedBy(item.publisher) : txt.originLabel(item.origin),
                txt.kindLabel(item.kind),
                item.version ? `v${item.version}` : null
              ].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>

        <div className="market-hero-actions">
          {!item.installed ? (
            <Button
              size="sm"
              loading={busy === 'ai'}
              disabled={!!busy}
              title={txt.aiInstallHint}
              onClick={() => void handleAiInstall()}
              data-testid="market-detail-ai-install"
            >
              <Sparkles className="size-3.5" />
              {txt.aiInstall}
            </Button>
          ) : (
            <>
              {supportsMultiAccount ? (
                <Button size="sm" loading={busy === 'ai'} disabled={!!busy} onClick={() => void handleAiInstall()} data-testid="market-detail-add-account">
                  <Plus className="size-3.5" />
                  {lang === 'en-US' ? 'AI Add Account' : 'AI 添加新账号'}
                </Button>
              ) : null}
              {item.updateAvailable ? (
                <Button size="sm" loading={busy === 'ai'} disabled={!!busy} onClick={() => void handleAiInstall()}>
                  <Sparkles className="size-3.5" /> {txt.updateAvailable}
                </Button>
              ) : null}
              {item.actionTarget.type === 'bundled' || item.actionTarget.type === 'minecraft' || item.actionTarget.type === 'pi-package' || item.actionTarget.type === 'archive' ? (
                <Button size="sm" variant="destructive-outline" loading={busy === 'remove'} disabled={!!busy} onClick={() => void handlePrimaryAction('remove')}>
                  <Trash2 className="size-3.5" /> {txt.remove}
                </Button>
              ) : null}
            </>
          )}

          {item.actionTarget.type === 'export' ? (
            <Button size="sm" variant="outline" loading={busy === 'install'} disabled={!!busy} onClick={() => void handlePrimaryAction('install')}>
              <Download className="size-3.5" /> {txt.exportBtn}
            </Button>
          ) : null}
        </div>
      </header>

      {notice ? (
        <div className="market-notice market-notice-row" data-tone={notice.kind} data-testid="market-detail-notice">
          <span>{notice.text}</span>
          {canReloadSession && notice.kind === 'ok' ? (
            <Button size="xs" variant="outline" loading={busy === 'reload'} disabled={!!busy} onClick={() => void handleReloadCurrentSession()} data-testid="market-mcp-reload-session">
              <SendHorizontal className="size-3" />
              {lang === 'en-US' ? 'Apply to current session' : '立即重载当前会话'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {item.risk ? (
        <div className="market-notice" data-tone="err">
          <AlertTriangle className="size-3.5" style={{ display: 'inline', marginRight: 6, verticalAlign: 'text-bottom' }} />
          {item.risk}
        </div>
      ) : null}

      <div className="market-detail-layout">
        {/* 左侧主内容区 */}
        <div className="market-detail-col-main">
          <section className="market-detail-block">
            {translatable ? (
              <div className="market-detail-block-head">
                <span className="market-detail-heading">{txt.sectionAbout}</span>
                <div className="market-tr-switcher" role="group" aria-label={txt.bilingualTranslate}>
                  <Languages className="size-3" aria-hidden="true" />
                  {(['bilingual', 'translated', 'original'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className="market-tr-mode-btn"
                      data-active={trMode === mode ? '1' : '0'}
                      onClick={() => setTrMode(mode)}
                    >
                      {mode === 'bilingual' ? txt.modeBilingual : mode === 'translated' ? txt.modeTranslated : txt.modeOriginal}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {translatable && trMode !== 'original' ? (
              <div className="market-bilingual-detail" data-testid="market-detail-bilingual">
                {descTr.status === 'streaming' || descTr.status === 'done' ? (
                  <p className="market-detail-lead market-tr-text">
                    {descTr.displayText}
                    {descTr.status === 'streaming' ? <span className="market-tr-caret" aria-hidden="true" /> : null}
                  </p>
                ) : descTr.status === 'pending' ? (
                  <span className="market-tr-pending">{txt.translating}</span>
                ) : null}
                {trMode === 'bilingual' || descTr.status === 'error' || descTr.status === 'pending' ? (
                  <p className="market-tr-orig-detail">{item.desc}</p>
                ) : null}
              </div>
            ) : (
              <p className="market-detail-lead">{item.desc}</p>
            )}
          </section>

          {/* MCP 连接器卡片（端点 / 多账号 / 非密钥参数 / 作用域） */}
          {mcpSpec ? (
            <section className="market-detail-block">
              <h2 className="market-detail-heading">{txt.sectionConnector}</h2>
              <div className="market-connector-card" data-testid="market-mcp-config-box">
                <div className="market-connector-top">
                  <div className="market-connector-id">
                    <MarketItemIcon item={item} />
                    <span className="market-connector-name">{item.name}</span>
                    <span className="market-badge" data-tone={item.installed ? 'ok' : 'muted'}>
                      {item.installed ? txt.installed : txt.notInstalled}
                    </span>
                    {mcpSpec.oauth ? <span className="market-badge" data-tone="accent">OAuth 2.1</span> : null}
                  </div>
                  <div className="market-connector-actions">
                    <Button
                      size="xs"
                      variant={customEditor ? 'outline' : 'ghost'}
                      disabled={!!busy}
                      onClick={() => openPiMcpEditor()}
                      data-testid="market-mcp-custom-btn"
                    >
                      <Code2 className="size-3" />
                      {customEditor
                        ? (lang === 'en-US' ? 'Hide pi Editor' : '收起原生配置')
                        : (lang === 'en-US' ? 'Custom (pi native)' : '直接配置 (pi 原生)')}
                    </Button>
                    <Button size="xs" variant="outline" loading={busy === 'ai'} disabled={!!busy} onClick={() => void handleAiInstall()}>
                      <Sparkles className="size-3" />
                      {item.installed && supportsMultiAccount
                        ? (lang === 'en-US' ? 'Add Account' : '添加账号')
                        : txt.aiInstall}
                    </Button>
                  </div>
                </div>

                <dl className="market-kv-grid">
                  <dt>{mcpSpec.transport === 'http' ? (lang === 'en-US' ? 'Endpoint' : '连接器 URL') : (lang === 'en-US' ? 'Command' : '启动命令')}</dt>
                  <dd className="market-kv-code-row">
                    <code className="market-kv-code">{mcpEndpoint}</code>
                    {mcpEndpoint ? (
                      <button
                        type="button"
                        className="market-icon-copy"
                        title={copied ? (lang === 'en-US' ? 'Copied' : '已复制') : (lang === 'en-US' ? 'Copy' : '复制')}
                        onClick={() => void copyEndpoint(mcpEndpoint)}
                      >
                        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                      </button>
                    ) : null}
                  </dd>

                  <dt>{lang === 'en-US' ? 'Transport' : '传输方式'}</dt>
                  <dd>{mcpSpec.transport === 'http' ? (lang === 'en-US' ? 'Remote HTTP / Streamable MCP' : '远程 HTTP MCP') : (lang === 'en-US' ? 'Local stdio process' : '本地 stdio 进程')}</dd>

                  {item.matchedInstances && item.matchedInstances.length > 0 ? (
                    <>
                      <dt>{lang === 'en-US' ? 'Detected' : '已检测实例'}</dt>
                      <dd>
                        <div className="market-tag-list">
                          {item.matchedInstances.map((inst) => (
                            <button
                              key={`${inst.scope}:${inst.id}`}
                              type="button"
                              className="market-badge market-instance-btn"
                              data-tone={inst.enabled ? 'ok' : 'muted'}
                              title={lang === 'en-US' ? 'Click to edit pi-native config' : '点击直接编辑该实例的 pi 原生配置'}
                              onClick={() => void editDetectedInstance(inst)}
                            >
                              <Users className="size-3" /> {inst.id} · {inst.scope === 'project' ? (lang === 'en-US' ? 'project' : '项目') : (lang === 'en-US' ? 'global' : '全局')}
                            </button>
                          ))}
                        </div>
                      </dd>
                    </>
                  ) : null}
                </dl>

                {customEditor ? (
                  <PiMcpEditor
                    key={`${customEditor.mode}:${customEditor.name}:${customEditor.scope}`}
                    lang={lang}
                    mode={customEditor.mode}
                    initialName={customEditor.name}
                    initialConfig={customEditor.config}
                    initialScope={customEditor.scope}
                    canChooseScope={canChooseScope}
                    busy={busy === 'direct-mcp'}
                    onCancel={() => setCustomEditor(null)}
                    onSubmit={handleDirectMcpSave}
                  />
                ) : null}

                {canChooseScope ? (
                  <div className="market-connector-field">
                    <label className="market-card-sub">{lang === 'en-US' ? 'Install scope' : '生效范围'}</label>
                    <div className="market-pills">
                      <button type="button" className="market-pill" data-active={scope === 'global' ? '1' : '0'} onClick={() => setScope('global')}>
                        {txt.scopeGlobal}
                      </button>
                      <button type="button" className="market-pill" data-active={scope === 'project' ? '1' : '0'} onClick={() => setScope('project')}>
                        {txt.scopeProject}
                      </button>
                    </div>
                  </div>
                ) : null}

                {supportsMultiAccount ? (
                  <div className="market-connector-field">
                    <label className="market-card-sub">
                      {lang === 'en-US'
                        ? 'Account / Profile alias (optional — keeps multiple accounts isolated)'
                        : '账号 / 实例别名（可选，填写后独立并存不覆盖默认实例）'}
                    </label>
                    <Input
                      size="sm"
                      value={accountAlias}
                      onValueChange={setAccountAlias}
                      placeholder={mcpSpec.accountLabelHint ?? 'work / personal'}
                      data-testid="market-mcp-account-alias"
                    />
                  </div>
                ) : null}

                {(mcpSpec.configFields ?? []).map((field) => (
                  <div key={field.key} className="market-connector-field">
                    <label className="market-card-sub">
                      {lang === 'en-US' ? (field.labelEn ?? field.label) : field.label}
                    </label>
                    {field.kind === 'secret' ? (
                      <div className="market-secret-hint">
                        <ShieldCheck className="size-3.5" />
                        <span>
                          {lang === 'en-US'
                            ? 'Secrets are never written in plaintext here; AI Install guides secure authentication.'
                            : '密钥不写明文配置，点「AI 安装」后由 Agent 按安全凭据流程引导鉴权。'}
                        </span>
                      </div>
                    ) : (
                      <Input
                        size="sm"
                        value={mcpSettings[field.key] ?? ''}
                        onValueChange={(val) => setMcpSettings((prev) => ({ ...prev, [field.key]: val }))}
                        placeholder={field.placeholder ?? ''}
                      />
                    )}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* pi 扩展包兼容度分析卡片 */}
          {item.kind === 'pi-package' && compat ? (
            <section className="market-detail-block">
              <h2 className="market-detail-heading">{txt.sectionCompat}</h2>
              <div className="market-connector-card" data-testid="market-pi-compat-box">
                <div className="market-connector-top">
                  <span className="market-badge" data-tone={compatBadgeTone(compat.level)}>
                    {compat.level === 'verified' && <ShieldCheck className="size-3" />} {txt.compatLabel(compat.level)}
                    {compat.testedVersion
                      ? (lang === 'en-US' ? ' (RPC tested)' : '（RPC 实测）')
                      : (compat.estimated
                      ? (lang === 'en-US' ? ' (metadata)' : '（包信息）')
                      : (lang === 'en-US' ? ' (static check)' : '（静态检查）'))}
                  </span>
                  {item.installed ? (
                    <Button variant="ghost" size="xs" loading={busy === 'inspect'} disabled={!!busy} onClick={() => void inspectPi()}>
                      <RefreshCw className="size-3" /> {txt.inspectCompat}
                    </Button>
                  ) : null}
                </div>
                <p className="market-detail-text">{lang === 'en-US' ? compat.summaryEn : compat.summary}</p>
                {compat.supportedCapabilities.length > 0 ? (
                  <div className="market-tag-list">
                    {compat.supportedCapabilities.map((cap) => (
                      <span key={cap} className="market-badge" data-tone="ok">{cap}</span>
                    ))}
                  </div>
                ) : null}
                {compat.issues.length > 0 ? (
                  <ul className="market-issue-list">
                    {compat.issues.map((issue, idx) => (
                      <li key={`${issue.kind}-${idx}`}>
                        {lang === 'en-US' ? issue.detailEn : issue.detail}
                        {issue.file ? ` (${issue.file})` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canChooseScope ? (
                  <div className="market-pills">
                    <button type="button" className="market-pill" data-active={scope === 'global' ? '1' : '0'} onClick={() => setScope('global')}>
                      {txt.scopeGlobal}
                    </button>
                    <button type="button" className="market-pill" data-active={scope === 'project' ? '1' : '0'} onClick={() => setScope('project')}>
                      {txt.scopeProject}
                    </button>
                  </div>
                ) : null}
                {item.installed && compat.recommendedFilter ? (
                  <Button variant="outline" size="sm" loading={busy === 'adapt'} disabled={!!busy} onClick={() => void applyAdapt()} data-testid="market-pi-apply-adapt">
                    <Sparkles className="size-3.5" /> {txt.applyCompat}
                  </Button>
                ) : null}
                {item.installed && item.actionTarget.type === 'pi-package' ? (
                  <PiPackageTrimmer
                    source={item.actionTarget.source}
                    scope={scope === 'project' ? 'project' : 'user'}
                    cwd={cwd}
                    onSaved={onChanged}
                  />
                ) : null}
              </div>
            </section>
          ) : null}

          {item.target || item.hint ? (
            <section className="market-detail-block">
              <h2 className="market-detail-heading">{txt.sectionTarget}</h2>
              <div className="market-connector-card">
                {item.target ? <p className="market-detail-text">{item.target}</p> : null}
                {item.hint ? <p className="market-detail-text">{item.hint}</p> : null}
              </div>
            </section>
          ) : null}

          {/* 试一试提示词卡片 */}
          {item.examples && item.examples.length > 0 ? (
            <section className="market-detail-block">
              <h2 className="market-detail-heading">{txt.sectionExamples}</h2>
              <div className="market-examples-list">
                {item.examples.map((example, idx) => (
                  <button key={idx} type="button" className="market-example-btn" onClick={() => tryPrompt(example)}>
                    <span>“{example}”</span>
                    <ArrowRight className="size-3.5 market-example-arrow" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        {/* 右侧元信息栏 */}
        <aside className="market-detail-col-meta">
          <div className="market-meta-item">
            <div className="market-meta-label">{txt.metaDeveloper}</div>
            <div className="market-meta-value">
              <span>{item.publisher || txt.originLabel(item.origin)}</span>
              {isVerified ? <CheckCircle2 className="market-verified-ico size-3.5" /> : null}
            </div>
          </div>

          <div className="market-meta-item">
            <div className="market-meta-label">{txt.metaSecurity}</div>
            <div className="market-meta-value-col">
              {mcpHost ? (
                <span>{lang === 'en-US' ? `Connects to ${mcpHost}` : `可向 ${mcpHost} 通信`}</span>
              ) : null}
              <span className="market-meta-muted">{txt.securityAutoReview}</span>
              {(item.permissions ?? []).map((perm, idx) => (
                <span key={idx} className="market-meta-muted">· {perm}</span>
              ))}
            </div>
          </div>

          <div className="market-meta-item">
            <div className="market-meta-label">{txt.metaAuth}</div>
            <div className="market-meta-value-col">
              {item.prerequisites && item.prerequisites.length > 0 ? (
                item.prerequisites.map((pre, idx) => <span key={idx}>{pre.label}</span>)
              ) : (
                <span className="market-meta-muted">{supportsMultiAccount ? txt.authViaAi : txt.authNotRequired}</span>
              )}
            </div>
          </div>

          <div className="market-meta-item">
            <div className="market-meta-label">{txt.metaCategory}</div>
            <div className="market-tag-list">
              <span className="market-badge">{txt.kindLabel(item.kind)}</span>
              <span className="market-badge" data-tone="muted">{txt.originLabel(item.origin)}</span>
              {supportsMultiAccount ? (
                <span className="market-badge" data-tone="muted">
                  <Users className="size-3" /> {lang === 'en-US' ? 'Multi-account' : '多账号'}
                </span>
              ) : null}
            </div>
          </div>

          {item.version ? (
            <div className="market-meta-item">
              <div className="market-meta-label">{txt.metaVersion}</div>
              <div className="market-meta-value">v{item.version}</div>
            </div>
          ) : null}

          <div className="market-meta-item">
            <div className="market-meta-label">{txt.metaMore}</div>
            <div className="market-meta-links">
              {item.url ? (
                <button type="button" className="market-meta-link" onClick={() => void window.yan.browser.openExternal(item.url!)}>
                  <span>{txt.openSource}</span>
                  <ArrowUpRight className="size-3.5" />
                </button>
              ) : null}
              <button type="button" className="market-meta-link" onClick={openAdvancedSettings}>
                <SlidersHorizontal className="size-3" />
                <span>{txt.openSettings}</span>
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* 相关推荐 */}
      {relatedItems.length > 0 && onSelectRelated ? (
        <section className="market-related-section">
          <h2 className="market-section-title">{txt.sectionRelated}</h2>
          <div className="market-row-grid">
            {relatedItems.map((rel, idx) => (
              <MarketRowItem
                key={rel.id}
                item={rel}
                index={idx}
                lang={lang}
                cwd={cwd}
                autoTranslate={autoTranslate && lang !== 'en-US'}
                onSelect={() => onSelectRelated(rel.id)}
              />
            ))}
          </div>
        </section>
      ) : null}
    </article>
  )
}
