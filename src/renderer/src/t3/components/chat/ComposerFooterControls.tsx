import { memo, useId, useRef, useState } from 'react'
import type { PermissionMode } from '../../../../../shared/approval'
import type { RuntimeModeOption } from '../../adapters/composer-permissions'
import { useT } from '../../../i18n'
import { Toggle, ToggleGroup, TooltipTrigger, Tooltip, TooltipHint } from '../../../ui'
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from './ComposerControl'
import { runtimeModeIcons, runtimeModeOrder } from './runtimeModeConfig'
import { cx } from '../../../ui/cx'
import './ComposerFooterControls.css'

const fallbackRuntimeModeOption: RuntimeModeOption = {
  mode: 'danger',
  label: '',
  description: '',
  icon: runtimeModeIcons.danger
}

export const ComposerFooterModeControls = memo(function ComposerFooterModeControls(props: {
  runtimeMode: PermissionMode
  size?: ComposerControlSize
  hidden?: boolean
  accessDisplay?: 'label' | 'icon' | 'hidden'
  onRuntimeModeChange: (mode: PermissionMode) => void
  onOpen?: () => void
}) {
  const t = useT()
  const size = props.size ?? 'sm'
  const accessDisplay = props.accessDisplay ?? 'label'
  const buttonRef = useRef<HTMLButtonElement>(null)
  const nextMode = runtimeModeOrder[(runtimeModeOrder.indexOf(props.runtimeMode) + 1) % runtimeModeOrder.length]
  const Icon = runtimeModeIcons[props.runtimeMode]
  const fullLabel = t(`permission.label.${props.runtimeMode}`)
  const toggleHint = props.onOpen ? '' : t('permission.toggle')

  if (accessDisplay === 'hidden') return null

  return (
    <TooltipTrigger>
      <ComposerControl ref={buttonRef} data-composer-shortcut="composer.mode" data-composer-permission-trigger="true" data-permission-mode={props.runtimeMode} size={size} className={cx(
                't3-permission-toggle',
                size === 'xs' && 't3-permission-toggle--xs'
              )} aria-label={toggleHint ? `${t('permission.title')}: ${fullLabel}. ${toggleHint}` : `${t('permission.title')}: ${fullLabel}`} onPress={() => (props.onOpen ? props.onOpen() : props.onRuntimeModeChange(nextMode))}>
        <ComposerControlIcon icon={Icon} size={size} />
      </ComposerControl>
      <Tooltip><TooltipHint label={toggleHint ? `${t('permission.title')}: ${fullLabel} · ${toggleHint}` : `${t('permission.title')}: ${fullLabel}`} /></Tooltip>
    </TooltipTrigger>
  )
})

export function ComposerPermissionsSection(props: {
  runtimeMode: PermissionMode
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>
  onRuntimeModeChange: (mode: PermissionMode) => void
}) {
  const t = useT()
  const [previewMode, setPreviewMode] = useState<PermissionMode | null>(null)
  const shownMode = previewMode ?? props.runtimeMode
  const shown =
    props.runtimeModeOptions.find((option) => option.mode === shownMode) ??
    fallbackRuntimeModeOption
  const descriptionId = useId()
  return (
    <div data-composer-permissions className="t3-permissions">
      <div className="t3-permissions__title">{t('permission.title')}</div>
      <ToggleGroup
        aria-label={t('permission.title')}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[props.runtimeMode]}
        onSelectionChange={(keys) => {
          const value = [...keys][0] as PermissionMode | undefined
          if (value !== undefined && value !== props.runtimeMode) props.onRuntimeModeChange(value)
        }}
        className="t3-permissions__group"
      >
        {props.runtimeModeOptions.map((option) => {
          const OptionIcon = option.icon
          return (
            <Toggle
              key={option.mode}
              id={option.mode}
              aria-label={option.label}
              aria-describedby={`${descriptionId}-${option.mode}`}
              onFocus={() => setPreviewMode(option.mode)}
              onBlur={() => setPreviewMode(null)}
              className="t3-permissions__option"
            >
              <OptionIcon aria-hidden="true" className="t3-icon--sm" />
            </Toggle>
          )
        })}
      </ToggleGroup>
      {props.runtimeModeOptions.map((option) => (
        <span key={option.mode} id={`${descriptionId}-${option.mode}`} className="sr-only">
          {option.description}
        </span>
      ))}
      <div className="t3-permissions__summary" aria-hidden="true">
        <span
          className={cx('t3-permissions__label', shownMode === props.runtimeMode && 't3-permissions__label--current')}
        >
          {shown.label}
        </span>
        <span className="t3-permissions__desc">{shown.description}</span>
      </div>
    </div>
  )
}
