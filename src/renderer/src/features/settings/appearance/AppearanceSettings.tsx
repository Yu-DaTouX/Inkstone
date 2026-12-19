import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import type { AppSettings } from '../../../../../shared/ipc'
import { FONT_UI_DEFAULT, resolveUiDensity, sanitizeFontList, sanitizeFontName } from '../../../../../shared/appearance'
import { useStore } from '../../../state/store'
import { filesHiddenStore } from '../../files/files-hidden'
import { filesText } from '../../files/files-text'
import { settingsText } from '../settings-text'
import { generalText } from '../general/general-text'
import {
  Button,
  SettingsBlockSubLine,
  SettingsCard,
  SettingsFold,
  SettingsInlineAlert,
  SettingsLine,
  SettingsPath,
  SettingsSegmented,
  SettingsSelect,
  SettingsSubLine,
  SettingsSwitch,
  SettingsText
} from '../coss/kit'
import { codeFontChoice } from '../../../lib/appearance-v3'
import { CODE_FONT_FILE_ACCEPT, CODE_FONT_FILE_MAX_MIB, getCodeFontFile, importCodeFontFile, removeCodeFontFile, subscribeCodeFontFile } from '../../../lib/code-font-file'
import { useTranscriptViews } from '../../../state/transcript-view'
import { TRANSCRIPT_VIEWS } from '../../session/transcript-view-model'
import { transcriptViewText } from '../../session/transcript-view-text'
import { StreamWidthSetting } from './StreamWidthSetting'
import { HomeBackgroundSettings } from './HomeBackgroundSettings'
import { InterfaceTuningSettings } from './InterfaceTuningSettings'
import { FontPreview } from './FontPreview'
import { revealTheme } from './theme-reveal'
import { ThemePicker } from './ThemePicker'

type FontChoice = 'sans' | 'serif' | 'maple' | 'mono' | 'custom'
type SendKeyChoice = 'enter' | 'ctrlEnter'

function fontPatch(kind: 'ui' | 'code', preset: string, custom?: string): Partial<AppSettings> {
  return (
    kind === 'ui'
      ? { fontUi: preset, ...(custom !== undefined ? { fontUiCustom: custom } : {}) }
      : { fontCode: preset, ...(custom !== undefined ? { fontCodeCustom: custom } : {}) }
  ) as Partial<AppSettings>
}

function centerOf(element: HTMLElement): { x: number; y: number } {
  const box = element.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

function reportSaveFailure(error: unknown): void {
  useStore.getState().notify('error', error instanceof Error ? error.message : String(error))
}

function CodeFontFileRow({ name }: { name: string | undefined }): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const change = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try {
      await action()
    } catch {
      setFailed(true)
      useStore.getState().notify('error', text.fontCodeFileError)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsBlockSubLine settingId="appearance-font-code-file" label={text.fontCodeFile}>
      {failed ? (
        <SettingsInlineAlert>{text.fontCodeFileError}</SettingsInlineAlert>
      ) : name ? (
        <SettingsPath>{name}</SettingsPath>
      ) : (
        <span className="text-muted-foreground text-xs">{text.fontCodeFileHint.replace('{max}', String(CODE_FONT_FILE_MAX_MIB))}</span>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="file"
          hidden
          ref={input}
          accept={CODE_FONT_FILE_ACCEPT}
          data-testid="v3-code-font-file-input"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void change(() => importCodeFontFile(file))
          }}
        />
        <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()} data-testid="v3-code-font-file-pick">
          {name ? text.fontCodeFileReplace : text.fontCodeFilePick}
        </Button>
        {name ? (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change(removeCodeFontFile)} data-testid="v3-code-font-file-remove">
            {text.fontCodeFileRemove}
          </Button>
        ) : null}
      </div>
    </SettingsBlockSubLine>
  )
}

function FontRow({ kind }: { kind: 'ui' | 'code' }): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)
  const patchSettings = useStore((s) => s.patchSettings)
  const uiPreset = useStore((s) => s.settings?.fontUi)
  const codePreset = useStore((s) => s.settings?.fontCode)
  const uiCustom = useStore((s) => s.settings?.fontUiCustom)
  const codeCustom = useStore((s) => s.settings?.fontCodeCustom)
  const file = useSyncExternalStore(subscribeCodeFontFile, getCodeFontFile, getCodeFontFile)
  const fileName = kind === 'code' ? file?.name : undefined
  const preset: string = kind === 'ui' ? uiPreset ?? 'sans' : codeFontChoice(codePreset)
  const custom = (kind === 'ui' ? uiCustom : codeCustom) ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? custom
  const clean = (value: string): string | undefined => (value === '' ? '' : kind === 'ui' ? sanitizeFontList(value) : sanitizeFontName(value))
  const valid = clean(shown) !== undefined
  const settingId = kind === 'ui' ? 'appearance-font-read' : 'appearance-font-code'
  const label = kind === 'ui' ? text.fontRead : text.fontCode

  useEffect(() => {
    setDraft(null)
  }, [preset])

  const commit = (): void => {
    if (draft === null) return
    const next = clean(draft)
    if (next === undefined) return
    setDraft(null)
    if (next === custom) return
    void patchSettings(fontPatch(kind, 'custom', next)).catch(reportSaveFailure)
  }

  const options: readonly { value: FontChoice; label: string; testId: string }[] =
    kind === 'ui'
      ? [
          { value: 'sans', label: text.fontSans, testId: 'v3-font-ui-sans' },
          { value: 'serif', label: text.fontSerif, testId: 'v3-font-ui-serif' },
          { value: 'maple', label: text.fontMaple, testId: 'v3-font-ui-maple' },
          { value: 'custom', label: text.fontCustom, testId: 'v3-font-ui-custom' }
        ]
      : [
          { value: 'mono', label: lang === 'en-US' ? `${text.fontMono} (${text.fontDefault})` : `${text.fontMono}（${text.fontDefault}）`, testId: 'v3-font-code-mono' },
          { value: 'maple', label: text.fontMaple, testId: 'v3-font-code-maple' },
          { value: 'custom', label: text.fontCustom, testId: 'v3-font-code-custom' }
        ]

  return (
    <SettingsLine
      settingId={settingId}
      label={label}
      description={kind === 'ui' ? text.fontReadDesc : text.fontCodeDesc}
      fill
      control={
        <SettingsSelect
          label={label}
          value={preset as FontChoice}
          options={options}
          testId={kind === 'ui' ? 'v3-font-ui' : 'v3-font-code'}
          onChange={(value) => {
            if (value !== 'custom') setDraft(null)
            void patchSettings(fontPatch(kind, value)).catch(reportSaveFailure)
          }}
        />
      }
      subOpen={preset === 'custom'}
      sub={
        <>
          <SettingsSubLine
            settingId={`${settingId}-custom`}
            label={text.fontCustom}
            description={
              fileName ? text.fontCodeFileActive : !valid ? <SettingsInlineAlert>{kind === 'ui' ? text.fontInvalidList : text.fontInvalid}</SettingsInlineAlert> : undefined
            }
            fill
            control={
              <SettingsText
                label={text.fontCustom}
                value={shown}
                maxLength={kind === 'ui' ? 128 : 64}
                placeholder={kind === 'ui' ? text.fontListPlaceholder : text.fontCustomPlaceholder}
                disabled={!!fileName}
                onChange={setDraft}
                onCommit={commit}
              />
            }
          />
          {kind === 'code' ? <CodeFontFileRow name={fileName} /> : null}
        </>
      }
      demo={<FontPreview kind={kind} />}
    />
  )
}

function SwitchLine({
  settingId,
  label,
  description,
  checked,
  onChange,
  testId
}: {
  settingId: string
  label: string
  description: string
  checked: boolean
  onChange: (next: boolean) => void
  testId: string
}): ReactElement {
  return (
    <SettingsLine
      settingId={settingId}
      label={label}
      description={description}
      control={<SettingsSwitch label={label} checked={checked} onChange={onChange} testId={testId} />}
    />
  )
}

export function AppearanceSettings(): ReactElement {
  const { lang, setLang, t } = useI18n()
  const text = settingsText(lang)
  const general = generalText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const theme = settings?.themeFollowSystem ? 'system' : settings?.theme === 'light' ? 'light' : settings?.darkStyle === 'oled' ? 'oled' : 'dark'
  const timeFormat = settings?.timeFormat ?? 'auto'
  const renderMath = settings?.renderMath !== false
  const density = resolveUiDensity(settings?.density, settings?.fontSizeUi)
  const reduceMotion = settings?.reduceMotion === true
  const sendKey: SendKeyChoice = settings?.sendKey === 'ctrlEnter' ? 'ctrlEnter' : 'enter'
  const tiles = settings?.workspaceTiles !== false
  const streamPlan = settings?.streamPlanCard !== false
  const smoothText = settings?.smoothText === true
  const files = filesText(lang)
  const hiddenStore = filesHiddenStore()
  const showHidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.getSnapshot, hiddenStore.getSnapshot)
  const viewText = transcriptViewText(lang)
  const transcriptView = useTranscriptViews((s) => s.defaultView)

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label={text.sectionAppearance}>
      <SettingsCard title={text.groupAppearanceLook}>
        <SettingsLine
          settingId="appearance-theme"
          label={text.theme}
          body={
            <ThemePicker
              label={text.theme}
              value={theme}
              systemDark={settings?.darkStyle === 'oled' ? 'oled' : 'dark'}
              options={[
                { value: 'system', label: text.themeSystem, testId: 'v3-theme-system' },
                { value: 'light', label: text.themeLight, testId: 'v3-theme-light' },
                { value: 'dark', label: text.themeDark, testId: 'v3-theme-dark' },
                { value: 'oled', label: text.themeOled, testId: 'v3-theme-oled' }
              ]}
              onChange={(value, from) => {
                const revert = revealTheme(value, centerOf(from))
                void patchSettings(
                  value === 'system' ? { themeFollowSystem: true }
                    : value === 'light' ? { theme: 'light', themeFollowSystem: false }
                      : { theme: 'dark', darkStyle: value === 'oled' ? 'oled' : 'gray', themeFollowSystem: false }
                ).catch((error: unknown) => {
                  revert()
                  reportSaveFailure(error)
                })
              }}
            />
          }
          subOpen={theme === 'system'}
          sub={
            <SettingsSubLine
              settingId="appearance-dark-style"
              label={text.themeDarkStyle}
              fill
              control={
                <SettingsSegmented
                  label={text.themeDarkStyle}
                  value={settings?.darkStyle === 'oled' ? 'oled' : 'gray'}
                  options={[
                    { value: 'gray', label: text.themeDarkGray, testId: 'v3-dark-style-gray' },
                    { value: 'oled', label: text.themeDarkOled, testId: 'v3-dark-style-oled' }
                  ]}
                  onChange={(value) => void patchSettings({ darkStyle: value }).catch(reportSaveFailure)}
                />
              }
            />
          }
        />

        <SettingsLine
          settingId="appearance-density"
          label={text.density}
          description={text.densityDesc}
          fill
          control={
            <SettingsSegmented
              label={text.density}
              value={density}
              options={[
                { value: 'compact', label: text.densityCompact, testId: 'v3-density-compact' },
                { value: 'comfortable', label: text.densityComfortable, testId: 'v3-density-comfortable' }
              ]}
              onChange={(value) => void patchSettings({ density: value, fontSizeUi: FONT_UI_DEFAULT }).catch(reportSaveFailure)}
            />
          }
        />

        <StreamWidthSetting />

        <SettingsLine
          settingId="appearance-sidebar-layout"
          label={text.sidebarLayout}
          fill
          control={
            <SettingsSegmented
              label={text.sidebarLayout}
              value={settings?.sidebarLayout === 'flat' ? 'flat' : 'projects'}
              options={[
                { value: 'projects', label: text.sidebarLayoutProjects, testId: 'v3-sidebar-layout-projects' },
                { value: 'flat', label: text.sidebarLayoutFlat, testId: 'v3-sidebar-layout-flat' }
              ]}
              onChange={(value) => void patchSettings({ sidebarLayout: value }).catch(reportSaveFailure)}
            />
          }
        />

        <SettingsLine
          settingId="appearance-transcript-view"
          label={viewText.label}
          description={viewText.description}
          fill
          control={
            <SettingsSegmented
              label={viewText.label}
              value={transcriptView}
              options={TRANSCRIPT_VIEWS.map((view) => ({ value: view, label: viewText.views[view], testId: `v3-transcript-view-${view}` }))}
              onChange={(value) => useTranscriptViews.getState().setDefaultView(value)}
            />
          }
        />

        <SwitchLine
          settingId="appearance-workspace-tiles"
          label={text.workspaceTiles}
          description={text.workspaceTilesDesc}
          checked={tiles}
          onChange={(next) => void patchSettings({ workspaceTiles: next }).catch(() => undefined)}
          testId="v3-workspace-tiles-toggle"
        />

        <SettingsLine
          settingId="appearance-stream-plan"
          label={text.streamPlanCard}
          fill
          control={
            <SettingsSegmented
              label={text.streamPlanCard}
              value={streamPlan ? 'stream' : 'composer'}
              options={[
                { value: 'stream', label: t('settings.appearance.planPosition.stream'), testId: 'v3-stream-plan-stream' },
                { value: 'composer', label: t('settings.appearance.planPosition.composer'), testId: 'v3-stream-plan-composer' }
              ]}
              onChange={(value) => void patchSettings({ streamPlanCard: value === 'stream' }).catch(reportSaveFailure)}
            />
          }
        />

        <SwitchLine
          settingId="appearance-render-math"
          label={text.renderMath}
          description={text.renderMathDesc}
          checked={renderMath}
          onChange={(next) => void patchSettings({ renderMath: next }).catch(reportSaveFailure)}
          testId="v3-render-math-toggle"
        />
      </SettingsCard>

      <SettingsCard title={text.groupAppearanceFonts}>
        <FontRow kind="ui" />
        <FontRow kind="code" />
      </SettingsCard>

      <InterfaceTuningSettings />

      <HomeBackgroundSettings />

      <SettingsCard title={text.groupAppearanceInput}>
        <SettingsLine
          settingId="appearance-language"
          label={text.language}
          fill
          control={
            <SettingsSegmented
              label={text.language}
              value={lang}
              options={[
                { value: 'zh-CN', label: '中文' },
                { value: 'en-US', label: 'English' }
              ]}
              onChange={(value) => {
                setLang(value)
                void patchSettings({ lang: value }).catch(reportSaveFailure)
              }}
            />
          }
        />

        <SettingsLine
          settingId="appearance-send-key"
          label={general.appearanceSendKey}
          description={general.appearanceSendKeyDesc}
          fill
          control={
            <SettingsSegmented
              label={general.appearanceSendKey}
              value={sendKey}
              options={[
                { value: 'enter', label: general.appearanceSendKeyEnter, testId: 'v3-send-key-enter' },
                { value: 'ctrlEnter', label: general.appearanceSendKeyCtrl, testId: 'v3-send-key-ctrl' }
              ]}
              onChange={(value) => void patchSettings({ sendKey: value }).catch(reportSaveFailure)}
            />
          }
        />

        <SettingsLine
          settingId="appearance-time-format"
          label={text.timeFormat}
          fill
          control={
            <SettingsSegmented
              label={text.timeFormat}
              value={timeFormat}
              options={[
                { value: 'auto', label: text.timeFormatAuto, testId: 'v3-time-format-auto' },
                { value: 'h12', label: text.timeFormat12, testId: 'v3-time-format-12' },
                { value: 'h23', label: text.timeFormat24, testId: 'v3-time-format-24' }
              ]}
              onChange={(value) => void patchSettings({ timeFormat: value === 'auto' ? undefined : value }).catch(reportSaveFailure)}
            />
          }
        />
      </SettingsCard>

      <SettingsFold label={text.advanced} testId="v3-appearance-advanced">
        <SettingsCard title={text.groupAppearanceFiles}>
          <SwitchLine
            settingId="appearance-files-show-hidden"
            label={files.showHidden}
            description={files.showHiddenDesc}
            checked={showHidden}
            onChange={(next) => hiddenStore.set(next)}
            testId="v3-files-show-hidden-toggle"
          />
        </SettingsCard>

        <SettingsCard title={text.groupAppearanceMotion}>
          <SwitchLine
            settingId="appearance-reduce-motion"
            label={text.reduceMotion}
            description={text.reduceMotionDesc}
            checked={reduceMotion}
            onChange={(next) => void patchSettings({ reduceMotion: next }).catch(() => undefined)}
            testId="v3-reduce-motion-toggle"
          />
          <SwitchLine
            settingId="appearance-smooth-text"
            label={text.smoothText}
            description={text.smoothTextDesc}
            checked={smoothText}
            onChange={(next) => void patchSettings({ smoothText: next }).catch(() => undefined)}
            testId="v3-smooth-text-toggle"
          />
        </SettingsCard>
      </SettingsFold>
    </section>
  )
}
