import { CircleAlertIcon, ShieldCheckIcon } from '../../../ui/icons'
import { useI18n, useT } from '../../../i18n'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useComposerTraits } from '../../adapters/composer-thinking'
import { usePermissionAdapter } from '../../adapters/composer-permissions'
import { useStore } from '../../../state/store'
import { sessionActionTarget } from '../../../state/slices/runtime'
import { sessionSettingKey, trackSessionSetting } from '../../../state/session-setting-changes'
import { ListBoxItem, Select } from '../../../ui'
import { activeSpeed, fastModeSupported, sessionSpeed, type SpeedMode } from '../../../../../shared/fast-mode'
import { cx } from '../../../ui/cx'
import { ComposerControl } from './ComposerControl'
import { ComposerFooterModeControls } from './ComposerFooterControls'
import { CompactComposerControlsMenu } from './CompactComposerControlsMenu'
import { ComposerAccessFooter, ComposerReasoningPanel, FastBolt } from './ComposerModelMenuPanels'
import { TraitsMenuContent, TraitsPicker } from './TraitsPicker'
import { resolveComposerControlsOwnership } from './composerControlsOwnership'
import './ComposerControlsBar.css'

export type ComposerModelMenu = {
  open: boolean
  onOpenChange: (open: boolean) => void
  aside: ReactNode
  footer: ReactNode
  badge: ReactNode
}

const REOPEN_GUARD_MS = 250
const SPEED_CACHE_WARN_TOKENS = 30_000

export function ComposerControlsBar(props: {
  modelPicker: (menu: ComposerModelMenu) => ReactNode
  collapsed: boolean
  hidden: boolean
  measuredHiddenBlockCount: number
  iconOnlyBlockCount: number
  showProviderUnavailable?: boolean
  providerSetupLabel?: string
  onOpenProviderSetup?: () => void
}) {
  const t = useT()
  const { lang } = useI18n()
  const traits = useComposerTraits()
  const permissions = usePermissionAdapter()
  const iconOnlyBlockCount = props.iconOnlyBlockCount
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    if (!menuOpen) return
    const { session } = useStore.getState()
    if (session?.model && session.model.provider !== 'antigravity' && session.thinkingLevelsStatus === 'unknown') {
      void window.yan.listThinkingLevels().catch(() => undefined)
    }
  }, [menuOpen])
  const closedAtRef = useRef(0)
  const changeMenuOpen = useCallback((open: boolean) => {
    if (!open) closedAtRef.current = performance.now()
    setMenuOpen(open)
  }, [])
  const openMenu = useCallback(() => {
    if (performance.now() - closedAtRef.current < REOPEN_GUARD_MS) return
    setMenuOpen(true)
  }, [])
  const unrestricted = permissions.mode !== 'danger'
  const antigravity = useStore((s) => s.session?.model?.provider === 'antigravity')
  const acpMode = useStore((s) => s.session?.antigravity?.mode)
  const acpModes = useStore((s) => s.session?.antigravity?.modes)
  const acpModeBlocked = useStore((s) => s.switchLoading || !!s.session?.isAgentRunning || !!s.session?.isStreaming || !!s.session?.isCompacting)
  const [changingAcpMode, setChangingAcpMode] = useState(false)
  const changeAcpMode = async (mode: string) => {
    if (changingAcpMode || mode === acpMode) return
    setChangingAcpMode(true)
    await trackSessionSetting(sessionSettingKey(useStore.getState()), (async () => {
      try {
        const target = await sessionActionTarget(useStore.getState)
        if (!target) return
        const result = await window.yan.antigravity.setMode(mode, target.expected)
        if (!result.ok && target.current()) useStore.getState().notify('error', result.error ?? t('state.error.settingFailed'))
      } catch (error) {
        useStore.getState().notify('error', String(error))
      } finally {
        setChangingAcpMode(false)
      }
    })())
  }
  const formatAcpMode = (id: string, rawName?: string): string => {
    if (id === 'default') return lang === 'en-US' ? 'CLI default approval' : 'CLI 默认审批'
    // 其余档位直接用 CLI 给的英文名（Auto、Plan、Accept edits），不加中文
    return rawName ?? id
  }
  const activeAcpOption = acpModes?.options.find(({ id }) => id === acpMode)
  const approvalLabel = acpMode
    ? formatAcpMode(acpMode, activeAcpOption?.name)
    : (lang === 'en-US' ? 'CLI approval' : 'CLI 审批')
  const peekedPath = useStore((s) => s.peekedPath)
  const sessionId = useStore((s) => s.peekedSessionId ?? (s.peekedPath ? undefined : s.session?.sessionId))
  const supportsSpeed = useStore((s) => fastModeSupported(s.session?.model))
  const isPendingSession = !sessionId || sessionId.startsWith('pending:')
  const fastSupported = supportsSpeed && (!peekedPath || !!sessionId)
  const ultrafastSupported = useStore((s) => s.session?.model?.ultrafastSupported === true)
  const speed = useStore((s) => activeSpeed(
    isPendingSession ? s.settings?.defaultSessionSpeed : sessionSpeed(s.settings?.sessionSpeeds, sessionId),
    ultrafastSupported
  ))
  const contextTokens = useStore((s) => s.stats?.contextUsage?.tokens ?? s.stats?.contextUsage?.compactedEstimate ?? 0)
  const cacheResetHint = !isPendingSession && !peekedPath && contextTokens >= SPEED_CACHE_WARN_TOKENS
    ? t('picker.speed.cacheResetHint')
    : undefined
  const patchSettings = useStore((s) => s.patchSettings)
  const notify = useStore((s) => s.notify)
  const setFast = useCallback(
    (value: SpeedMode) => {
      if (value === 'ultrafast' && !ultrafastSupported) return
      const mode = value === 'ultrafast' ? value : value === 'fast'
      if (!sessionId || sessionId.startsWith('pending:')) {
        void patchSettings({ defaultSessionSpeed: mode }).catch((error) => notify('error', String(error)))
        return
      }
      void trackSessionSetting(sessionSettingKey(useStore.getState()), patchSettings({ sessionSpeeds: { [sessionId]: mode } }))
        .catch((error) => notify('error', String(error)))
    },
    [notify, patchSettings, sessionId, ultrafastSupported]
  )
  const menu: ComposerModelMenu = {
    open: menuOpen,
    onOpenChange: changeMenuOpen,
    aside: traits ? <ComposerReasoningPanel traits={traits} /> : null,
    badge: fastSupported && speed !== 'standard' ? <FastBolt ultra={speed === 'ultrafast'} label={t(speed === 'ultrafast' ? 'picker.speed.ultrafast' : 'picker.speed.fast')} /> : null,
    footer: antigravity ? (
      <div className="composer-model-menu__access-row" data-testid="antigravity-permission" data-permission-mode={acpMode}>
        <span>{lang === 'en-US' ? 'Antigravity permissions' : 'Antigravity 权限'}</span>
        {acpModes && acpModes.options.length > 1 ? (
          <Select size="sm" aria-label={lang === 'en-US' ? 'Antigravity permission mode' : 'Antigravity 权限档'}
            selectedKey={acpMode} isDisabled={acpModeBlocked || changingAcpMode} onSelectionChange={(key) => typeof key === 'string' && void changeAcpMode(key)}>
            {acpModes.options.map(({ id, name, description }) => (
              <ListBoxItem key={id} id={id} textValue={formatAcpMode(id, name)}>
                <span title={description}>{formatAcpMode(id, name)}</span>
              </ListBoxItem>
            ))}
          </Select>
        ) : <span>{approvalLabel}</span>}
      </div>
    ) : (
      <ComposerAccessFooter
        speed={fastSupported ? { value: speed, ultrafastSupported, cacheResetHint, onChange: setFast } : null}
        mode={permissions.mode}
        onModeChange={permissions.requestMode}
      />
    )
  }

  const {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: restingHiddenBlockCount,
    hiddenBlockIds: hiddenRestingBlockIds,
    traitsHidden: traitsBlockHidden
  } = resolveComposerControlsOwnership({
    matchesDefault: permissions.matchesDefault,
    hasTraits: traits !== null,
    showMode: antigravity || unrestricted,
    collapsed: props.collapsed,
    measuredHiddenBlockCount: props.measuredHiddenBlockCount
  })
  const size = props.collapsed ? 'xs' : 'sm'
  const overflowTraits = hiddenRestingBlockIds.includes('traits')
  const restingBlockDefs = [
    ...(traits
      ? [
          {
            id: 'traits',
            content: (
              <TraitsPicker
                traits={traits}
                size={size}
                hidden={props.hidden || traitsBlockHidden}
                isComposerOwned
                onOpen={openMenu}
                expanded={menuOpen}
              />
            )
          }
        ]
      : []),
    ...(!showModeBlock
      ? []
      : [
          {
            id: 'mode',
            content: antigravity ? (
              <ComposerControl onPress={openMenu} size={size} aria-label={approvalLabel}>
                <ShieldCheckIcon className="t3-icon--md" />
                {approvalLabel}
              </ComposerControl>
            ) : (
              <ComposerFooterModeControls
                runtimeMode={permissions.mode}
                size={size}
                hidden={props.hidden || restingHiddenBlockCount > 0}
                accessDisplay={accessDisplay}
                onRuntimeModeChange={permissions.requestMode}
                onOpen={openMenu}
              />
            )
          }
        ])
  ]

  return (
    <>
      {props.showProviderUnavailable ? (
        <ComposerControl
          isDisabled={!props.onOpenProviderSetup}
          onPress={() => props.onOpenProviderSetup?.()}
          data-chat-provider-unavailable="true"
          className="t3-controls-bar__setup"
        >
          <CircleAlertIcon className="t3-icon--md" />
          {props.providerSetupLabel}
        </ComposerControl>
      ) : (
        <>
          {props.modelPicker(menu)}
          {restingBlockDefs.map((def, index) => {
            const hidden = index >= restingBlockDefs.length - restingHiddenBlockCount
            return (
              <div
                key={def.id}
                data-resting-block={def.id}
                data-composer-block-icon-only={
                  index >= restingBlockDefs.length - iconOnlyBlockCount ? 'true' : 'false'
                }
                aria-hidden={hidden || undefined}
                inert={hidden || undefined}
                className={cx(
                  't3-controls-bar__block',
                  def.id === 'traits' && 't3-controls-bar__block--traits',
                  hidden && 't3-controls-bar__block--hidden',
                  index >= restingBlockDefs.length - iconOnlyBlockCount &&
                    't3-controls-bar__block--icon-only'
                )}
              >
                {def.content}
              </div>
            )
          })}
          <div
            data-resting-controls-overflow
            aria-hidden={!overflowTraits || undefined}
            inert={!overflowTraits || undefined}
            className={cx(
              't3-controls-bar__overflow',
              !overflowTraits && 't3-controls-bar__block--hidden'
            )}
          >
            <CompactComposerControlsMenu
              runtimeMode={permissions.mode}
              runtimeModeOptions={permissions.options}
              size={size}
              hidden={props.hidden || !overflowTraits}
              traitsMenuContent={
                overflowTraits && traits ? (
                  <TraitsMenuContent traits={traits} />
                ) : undefined
              }
              showPermissions={false}
              onRuntimeModeChange={permissions.requestMode}
            />
          </div>
        </>
      )}
    </>
  )
}
