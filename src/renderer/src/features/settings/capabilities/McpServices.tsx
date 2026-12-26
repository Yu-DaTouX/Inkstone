import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { ANTIGRAVITY_PROVIDER } from '../../../../../shared/antigravity'
import { MCP_SETTINGS_CHANGED, notifyMcpSettingsChanged, reloadCurrentMcp, mcpViewKey as viewKey } from '../../../state/mcp-settings'
import { Button, SettingsLine, SettingsSegmented, SettingsSwitch } from '../coss/kit'
import { ArrowRightLeft, ChevronDown, ChevronRight, Gauge, Pencil, Plug, Plus, RefreshCw, RotateCcw, SendHorizontal, Trash2 } from '../../../ui/icons'
import { cn } from '../../../ui-coss/cn'
import type { CapabilitySettingsSnapshot } from '../../../../../shared/ipc'
import type { McpSettingsMutation, McpSettingsScope, McpSettingsService, McpSettingsSnapshot } from '../../../../../shared/mcp-settings'
import { useConfirm } from './confirm'
import { Actions, Done, Empty, Entry, Group, IconAction, Item, ListSkeleton, MainAction, Meta, Note, Panel, Raw, StatusBadge, Warn } from './rows'
import { McpServiceForm } from './McpServiceForm'
import { PiMcpEditor } from './PiMcpEditor'
import { mcpServicesText } from './mcp-services-text'
import { summarizeMcpStatus } from './mcp-status-summary'
import { useCodegraphStatus } from './CodegraphStatusRow'

export function McpServices() {
  const { lang } = useI18n()
  const t = useT()
  const text = mcpServicesText(lang)
  const confirm = useConfirm()
  const sessionKey = useStore((s) => JSON.stringify([s.activeRunnerId, s.session?.sessionId, s.session?.cwd, s.peekedSessionId, s.peekedPath]))
  const nativeStatus = useStore((s) => s.nativeMcpStatus)
  const runtimeBusy = useStore((s) => s.runners.some((runner) => runner.running) || !!s.session?.isAgentRunning || !!s.session?.isStreaming || !!s.session?.isCompacting)
  const previousBusy = useRef(runtimeBusy)
  const [snapshot, setSnapshot] = useState<McpSettingsSnapshot | null>(null)
  const [runtime, setRuntime] = useState<CapabilitySettingsSnapshot | null>(null)
  const [scope, setScope] = useState<McpSettingsScope>('global')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  const [warning, setWarning] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const requestId = useRef(0)
  const statusTimer = useRef<number | undefined>(undefined)
  const ownedStatus = useRef<unknown>(null)
  const refresh = useCallback(async (): Promise<void> => {
    const request = ++requestId.current
    const view = viewKey()
    setLoading(true)
    const [services, diagnostics] = await Promise.allSettled([window.yan.capabilities.mcpServices(), window.yan.capabilities.snapshot()])
    if (request !== requestId.current || view !== viewKey()) return
    if (services.status === 'fulfilled') {
      setSnapshot(services.value)
      if (!services.value.project) setScope('global')
      setError('')
    } else setError(services.reason instanceof Error ? services.reason.message : String(services.reason))
    setRuntime(diagnostics.status === 'fulfilled' ? diagnostics.value : null)
    setLoading(false)
  }, [])
  useEffect(() => {
    setSnapshot(null)
    setRuntime(null)
    setAdding(false)
    setNotice('')
    setWarning('')
    setBusy(false)
    void refresh()
    return () => {
      requestId.current++
      window.clearTimeout(statusTimer.current)
      if (useStore.getState().nativeMcpStatus === ownedStatus.current) useStore.setState({ nativeMcpStatus: null })
    }
  }, [sessionKey, refresh])
  useEffect(() => {
    if (previousBusy.current === runtimeBusy) return
    previousBusy.current = runtimeBusy
    void refresh()
  }, [runtimeBusy, refresh])
  useEffect(() => {
    const changed = (): void => { void refresh() }
    window.addEventListener(MCP_SETTINGS_CHANGED, changed)
    return () => window.removeEventListener(MCP_SETTINGS_CHANGED, changed)
  }, [refresh])

  const change = async (input: McpSettingsMutation): Promise<void> => {
    const view = viewKey()
    setBusy(true)
    setError('')
    setErrorDetail('')
    setNotice('')
    setWarning('')
    try {
      const result = await window.yan.capabilities.changeMcpService(input)
      if (view !== viewKey()) return
      if (!result.ok) setError(result.error || text.failed)
      else {
        const effect = result.takesEffect === 'next-call' ? text.nextCall : text.nextSession
        setNotice(effect)
        setWarning(result.warning ?? '')
        notifyMcpSettingsChanged()
        if (input.action === 'add') setAdding(false)
        await refresh()
      }
    } catch (cause) { if (view === viewKey()) setError(cause instanceof Error ? cause.message : text.failed) }
    finally { if (view === viewKey()) setBusy(false) }
  }
  const apply = async (): Promise<void> => {
    const sessionId = useStore.getState().session?.sessionId
    if (!sessionId || !snapshot) return
    const view = viewKey()
    setBusy(true)
    setError('')
    setErrorDetail('')
    setNotice('')
    setWarning('')
    try {
      await reloadCurrentMcp(sessionId, snapshot.context)
      if (view === viewKey()) { setNotice(text.applied); await refresh() }
    } catch (cause) { if (view === viewKey()) setError(cause instanceof Error ? cause.message : text.failed) }
    finally { if (view === viewKey()) setBusy(false) }
  }
  const mutate = async (service: McpSettingsService, action: 'enable' | 'disable' | 'inherit' | 'remove' | 'move', target = scope): Promise<void> => {
    if (!snapshot) return
    if (action === 'remove' || action === 'move') {
      const accepted = await confirm({ title: action === 'remove' ? text.confirmRemove : text.confirmMove,
        body: action === 'remove' ? (scope === 'global' ? text.removeGlobal : text.removeProject) : (target === 'global' ? text.toGlobal : text.toProject),
        confirmLabel: action === 'remove' ? text.remove : text.move, tone: action === 'remove' ? 'danger' : 'default' })
      if (!accepted) return
    }
    await change({ context: snapshot.context, revision: snapshot.revision, scope: target, key: service.key, action })
  }
  const check = async (service?: McpSettingsService): Promise<void> => {
    const view = viewKey()
    setBusy(true)
    setNotice('')
    setWarning('')
    setError('')
    setErrorDetail('')
    try {
      if (!service) {
        const state = useStore.getState()
        if (!state.session?.sessionId || state.session.isAgentRunning || state.session.isStreaming || state.session.isCompacting || !runtime?.nativeMcpAvailable) throw new Error(text.busy)
        const request = { sessionId: state.session.sessionId, pending: true, text: '' }
        ownedStatus.current = request
        useStore.setState({ nativeMcpStatus: request })
        window.clearTimeout(statusTimer.current)
        statusTimer.current = window.setTimeout(() => {
          if (useStore.getState().nativeMcpStatus === request) useStore.setState({ nativeMcpStatus: { ...request, pending: false, text: t('cap.nativeMcpTimeout') } })
        }, 30_000)
        if (!(await state.send('/mcp')) && useStore.getState().nativeMcpStatus === request) {
          useStore.setState({ nativeMcpStatus: null })
          throw new Error(text.failed)
        }
      } else {
        const start = await window.yan.capabilities.verify(service.name)
        if (!start.ok || !start.operationId) throw new Error(start.error || text.failed)
        for (let attempt = 0; attempt < 70 && view === viewKey(); attempt++) {
          await new Promise((resolve) => window.setTimeout(resolve, 350))
          const result = await window.yan.capabilities.verification(start.operationId)
          if (result && result.state !== 'connecting') {
            if (view !== viewKey()) return
            if (result.state !== 'error') setNotice(t(`cap.operation.${result.state}` as 'cap.operation.ready'))
            await refresh()
            if (result.state === 'error' && view === viewKey()) {
              setError(`${service.title}${lang === 'en-US' ? ': ' : '：'}${t('cap.operation.error')}`)
              setErrorDetail(result.error ?? '')
            }
            return
          }
        }
        if (view === viewKey()) throw new Error(t('cap.nativeMcpTimeout'))
      }
    } catch (cause) { if (view === viewKey()) setError(cause instanceof Error ? cause.message : text.failed) }
    finally { if (view === viewKey()) setBusy(false) }
  }
  const services = snapshot ? (scope === 'global' ? snapshot.global : snapshot.projectServices).filter((service) => !service.pluginManaged || service.conflict || service.overridden) : []
  const session = useStore.getState().session
  const antigravitySession = useStore((s) => s.session?.model?.provider === ANTIGRAVITY_PROVIDER)
  const previewing = !!useStore.getState().peekedPath || !!useStore.getState().peekedSessionId
  const sessionToolsDisabled = busy || loading || runtimeBusy || (!runtime?.nativeMcpAvailable && !antigravitySession) || !session?.sessionId || previewing
  // pi 原生服务的加载状态是整个会话共用的一个事实，只在列表上方说一次。
  const nativeNote = snapshot && services.some((service) => service.backend === 'native' && !service.special && !service.conflict && !(service.scope === 'project' && !snapshot.projectTrusted))
    ? snapshot.nativeConfigChanged === true ? text.configChanged : snapshot.nativeConfigChanged === false ? text.configRead : text.configUnknown
    : null
  const notices = [
    scope === 'project' && snapshot && !snapshot.projectTrusted ? <Warn key="untrusted">{text.untrusted}</Warn> : null,
    error ? <div key="error" className="flex flex-col gap-2"><Warn>{error}</Warn>{errorDetail ? <McpRaw label={t('cap.operation.errorDetail')} testId="mcp-check-error">{errorDetail}</McpRaw> : null}</div> : null,
    notice ? <Done key="notice">{notice}</Done> : null,
    warning ? <McpWarning key="warning" text={warning} /> : null,
    ...(snapshot?.errors.map((problem) => <Warn key={problem}>{problem}</Warn>) ?? []),
    nativeNote ? <Note key="native">{nativeNote}</Note> : null
  ].filter(Boolean)
  const sessionStatus = nativeStatus && nativeStatus.sessionId === useStore.getState().session?.sessionId ? nativeStatus : null
  return <Panel label={text.title}>
    <Group title={text.title} desc={scope === 'global' ? text.globalHint : text.projectHint} settingId="caps-mcp-servers" actions={<>
      <IconAction label={text.refresh} icon={RefreshCw} busy={loading} disabled={busy} onClick={() => void refresh()} testId="caps-mcp-reload" />
      <span className="contents" data-setting-id="caps-mcp-native-status">
        <IconAction label={text.checkSession} icon={Gauge} busy={!!nativeStatus?.pending} disabled={sessionToolsDisabled || antigravitySession || !runtime?.nativeMcpAvailable || !!nativeStatus?.pending} onClick={() => void check()} testId="caps-native-mcp" />
      </span>
      <IconAction label={text.apply} icon={SendHorizontal} disabled={sessionToolsDisabled} onClick={() => void apply()} testId="mcp-apply" />
      <MainAction icon={Plus} disabled={!snapshot || busy || loading} onClick={() => setAdding((value) => !value)} testId="mcp-add">{text.add}</MainAction>
    </>}>
      {snapshot?.project ? <SettingsLine label={text.scopeLabel} fill control={<SettingsSegmented label={text.scopeLabel} value={scope} disabled={busy || loading}
        onChange={(value) => { setScope(value); setAdding(false); setNotice(''); setWarning('') }} options={[
          { value: 'global', label: text.global, testId: 'mcp-scope-global' },
          { value: 'project' as const, label: snapshot.project.name || snapshot.project.cwd.split(/[\\/]/).filter(Boolean).pop() || text.project, testId: 'mcp-scope-project' }
        ]} />} /> : null}
      {notices.length ? <Item>{notices}</Item> : null}
      {adding && snapshot ? <McpServiceForm snapshot={snapshot} initialScope={scope} onSave={change} onCancel={() => setAdding(false)} busy={busy} /> : null}
      {loading && !snapshot ? <ListSkeleton rows={3} /> : <div className="flex flex-col divide-y divide-border" data-testid="mcp-services">
        {services.map((service) => <McpServiceRow key={`${scope}:${service.key}`} service={service} snapshot={snapshot!} scope={scope} runtime={runtime} busy={busy || loading} onMutate={mutate} onChange={change} onCheck={check} />)}
      </div>}
      {snapshot && !services.length ? <Empty>{`${text.noServices}${text.emptyChat}`}</Empty> : null}
      {sessionStatus ? <Item><div className="flex flex-col gap-1" role="status" data-testid="mcp-session-result"><Meta>{text.checkResult}</Meta>
        {sessionStatus.pending ? <Meta>{text.checking}</Meta> : <Raw>{sessionStatus.text}</Raw>}</div></Item> : null}
    </Group>
  </Panel>
}

function McpRaw({ label, testId, children }: { label: string; testId: string; children: string }) {
  return <pre className="m-0 max-h-60 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs select-text whitespace-pre-wrap break-all" tabIndex={0} role="region" aria-label={label} data-testid={testId}>{children}</pre>
}

function McpWarning({ text }: { text: string }) {
  const [head, ...rest] = text.split('\n')
  const detail = rest.join('\n').trim()
  return <div className="flex flex-col gap-2">
    <Warn>{head}</Warn>
    {detail ? <McpRaw label={head} testId="mcp-change-warning">{detail}</McpRaw> : null}
  </div>
}

function McpServiceRow({ service, snapshot, scope, runtime, busy, onMutate, onChange, onCheck }: {
  service: McpSettingsService; snapshot: McpSettingsSnapshot; scope: McpSettingsScope; runtime: CapabilitySettingsSnapshot | null; busy: boolean
  onMutate(service: McpSettingsService, action: 'enable' | 'disable' | 'inherit' | 'remove' | 'move', target?: McpSettingsScope): Promise<void>
  onChange(input: McpSettingsMutation): Promise<void>
  onCheck(service: McpSettingsService): Promise<void>
}) {
  const { lang } = useI18n()
  const text = mcpServicesText(lang)
  const [details, setDetails] = useState(false)
  const [editing, setEditing] = useState(false)
  const sessionBusy = useStore((s) => !!s.session?.isAgentRunning || !!s.session?.isStreaming || !!s.session?.isCompacting)
  const actual = runtime?.servers.find((item) => item.id === service.name)
  const status = service.backend === 'native'
    ? service.scope === 'project' && !snapshot.projectTrusted ? text.untrusted : null
    : actual ? summarizeMcpStatus(actual).detail : text.configUnknown
  const locked = busy || !!service.conflict || scope === 'project' && !snapshot.projectTrusted || service.backend === 'host' && snapshot.busy
  const checkDisabled = locked || !service.enabled || sessionBusy
  const owner = service.owner === 'pi' ? text.piNote : text.hostNote
  const canEditNative = service.backend === 'native' && !service.pluginManaged && !service.conflict && !locked
  const isOverrideMode = scope === 'project' && service.inherited
  if (service.special) {
    return <Entry testId="mcp-service" name={text.computer} meta={[owner, service.enabled ? text.enabled : text.disabled]}
      actions={<IconAction label={text.openTools} icon={ChevronRight} onClick={() => useStore.getState().openSettings('tools')} />} />
  }
  const nativeMeta = service.backend === 'native'
    ? [
        service.exposure ?? 'codemode',
        service.toolExposureCount ? (lang === 'en-US' ? `${service.toolExposureCount} tool rules` : `${service.toolExposureCount} 条工具规则`) : null,
        service.hasOAuth ? 'OAuth 2.1' : null,
        service.hasHeaders ? 'Headers' : null
      ]
    : []
  return <Entry testId="mcp-service" name={service.title}
    badge={scope === 'global' ? undefined : <StatusBadge tone="neutral">{service.scope === 'project' ? text.projectOnly : service.inherited ? text.inherited : text.allSessions}</StatusBadge>}
    control={service.pluginManaged ? undefined : <SettingsSwitch label={`${service.title} · ${scope === 'global' ? text.allSessions : text.projectOnly}`} checked={service.enabled} disabled={locked} onChange={(value) => void onMutate(service, value ? 'enable' : 'disable')} testId="mcp-service-toggle" />}
    meta={[owner, ...nativeMeta, service.overridden ? (service.projectOverride?.enabled !== undefined ? (service.enabled ? text.projectOn : text.projectOff) : (lang === 'en-US' ? 'Project override' : '本项目已覆写暴露策略')) : null, service.conflict ? text.conflict : status]}
    metaTitle={[owner, service.source, service.connection || service.transport].filter(Boolean).join(' · ')}
    actions={<>
      {canEditNative ? (
        <IconAction
          label={isOverrideMode ? (lang === 'en-US' ? 'Project override' : '项目覆写') : (lang === 'en-US' ? 'Edit config' : '编辑配置')}
          icon={Pencil}
          disabled={locked}
          onClick={() => setEditing((v) => !v)}
          testId={`mcp-edit-${service.name}`}
        />
      ) : null}
      {service.backend === 'host' ? <IconAction label={text.check} icon={Plug} disabled={checkDisabled} onClick={() => void onCheck(service)} /> : null}
      {scope === 'project' && service.inherited && service.overridden ? <IconAction label={text.inherit} icon={RotateCcw} disabled={locked} onClick={() => void onMutate(service, 'inherit')} /> : null}
      <Button variant="ghost" size="icon-sm" aria-label={text.details} title={text.details} aria-expanded={details} onClick={() => setDetails((value) => !value)}>
        <ChevronDown className={cn('size-3.5 transition-transform motion-reduce:transition-none', details && 'rotate-180')} aria-hidden="true" />
      </Button>
    </>}>
    {service.backend === 'host' && snapshot.busy ? <Meta>{text.busy}</Meta> : null}
    {service.name === 'codegraph' ? <CodegraphDetails revision={snapshot.revision} /> : null}
    {editing && canEditNative ? (
      <div className="pt-2">
        <PiMcpEditor
          lang={lang}
          mode={isOverrideMode ? 'override' : 'edit'}
          initialName={service.name}
          initialConfig={service.config}
          initialOverride={service.projectOverride}
          initialScope={scope}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSubmit={async ({ config, overridePatch }) => {
            if (isOverrideMode && overridePatch) {
              await onChange({
                action: 'override',
                scope: 'project',
                context: snapshot.context,
                revision: snapshot.revision,
                key: service.key,
                patch: overridePatch
              })
              setEditing(false)
            } else if (config) {
              await onChange({
                action: 'update',
                scope: service.scope,
                context: snapshot.context,
                revision: snapshot.revision,
                key: service.key,
                config
              })
              setEditing(false)
            }
          }}
        />
      </div>
    ) : null}
    {details ? <div className="ms-0.5 flex flex-col gap-1.5 border-border border-s-2 ps-4" data-testid="mcp-service-details">
      <Meta>{text.source}：<span className="font-mono">{service.source}</span></Meta>
      <Meta>{text.connection}：<span className="font-mono">{service.connection || service.transport}</span></Meta>
      {service.pluginManaged ? null : <Actions>
        {snapshot.project && snapshot.projectTrusted ? <MainAction icon={ArrowRightLeft} disabled={locked} onClick={() => void onMutate(service, 'move', service.scope === 'global' ? 'project' : 'global')}>{service.scope === 'global' ? text.moveProject : text.moveGlobal}</MainAction> : null}
        {!service.inherited ? <IconAction label={text.remove} icon={Trash2} danger disabled={locked} onClick={() => void onMutate(service, 'remove')} /> : null}
      </Actions>}
    </div> : null}
  </Entry>
}

function CodegraphDetails({ revision }: { revision: string }) {
  const status = useCodegraphStatus(revision)
  if (!status) return null
  return <>
    <Meta title={status.metaTitle}>{status.meta.slice(1).join(' · ')}</Meta>
    {status.action ? <Actions>{status.action}</Actions> : null}
    {status.result}
  </>
}
