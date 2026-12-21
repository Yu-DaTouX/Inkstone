import { memo, useRef, type ReactNode } from 'react'
import { EllipsisIcon } from '../../../ui/icons'
import type { PermissionMode } from '../../../../../shared/approval'
import type { RuntimeModeOption } from '../../adapters/composer-permissions'
import { useT } from '../../../i18n'
import { Tooltip, TooltipHint, TooltipTrigger } from '../../../ui'
import { Popover, PopoverPopup, keepOpenForAnchor } from '../../../ui-coss/popover'
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from './ComposerControl'
import { ComposerPermissionsSection } from './ComposerFooterControls'
import { composerFloatingLayerProps, composerMenuClosed } from './composerEventScope'
import { ComposerMenuCloseProvider } from './composerMenuClose'
import { useComposerMenuState } from './useComposerMenuState'
import './ComposerControlMenus.css'

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: PermissionMode
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>
  traitsMenuContent?: ReactNode
  showPermissions?: boolean
  size?: ComposerControlSize
  hidden?: boolean
  onRuntimeModeChange: (mode: PermissionMode) => void
}) {
  const t = useT()
  const size = props.size ?? 'sm'
  const [open, setOpen] = useComposerMenuState(props.hidden)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (!next) composerMenuClosed()
  }

  return (
    <>
      <TooltipTrigger>
        <ComposerControl
          ref={triggerRef}
          aria-haspopup="dialog"
          aria-expanded={open}
          onPress={() => changeOpen(!open)}
          size={size}
          className="t3-compact-menu__trigger"
          aria-label={t('composer.t3.moreControls')}
          data-composer-shortcut={
            [
              props.showPermissions !== false ? 'composer.mode' : null,
              props.traitsMenuContent ? 'composer.effort' : null
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
        >
          <ComposerControlIcon icon={EllipsisIcon} size={size} />
        </ComposerControl>
        <Tooltip><TooltipHint label={t('composer.t3.moreControls')} /></Tooltip>
      </TooltipTrigger>
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          // 点触发按钮由按钮自己处理，避免先关后开
          if (keepOpenForAnchor(triggerRef, next, details)) return
          changeOpen(next)
        }}
      >
        <PopoverPopup
          anchor={triggerRef}
          side="top"
          align="start"
          padding="compact"
          finalFocus={false}
          aria-label={t('composer.t3.moreControls')}
          className="t3-compact-menu__dialog"
          {...composerFloatingLayerProps}
        >
          <ComposerMenuCloseProvider value={() => setOpen(false)}>
          {props.traitsMenuContent ? (
            <>
              {props.traitsMenuContent}
              {props.showPermissions !== false ? (
                <div className="t3-compact-menu__separator" role="separator" />
              ) : null}
            </>
          ) : null}
          {props.showPermissions === false ? null : (
            <ComposerPermissionsSection
              runtimeMode={props.runtimeMode}
              runtimeModeOptions={props.runtimeModeOptions}
              onRuntimeModeChange={(mode) => {
                props.onRuntimeModeChange(mode)
                setOpen(false)
              }}
            />
          )}
          </ComposerMenuCloseProvider>
        </PopoverPopup>
      </Popover>
    </>
  )
})
