import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { ArrowRight, BarChart3, Check, FileText, FolderOpen, Globe, Play } from '../../ui/icons'
import { useI18n, useT } from '../../i18n'
import { isLang } from '../../i18n/lang'
import { useStore } from '../../state/store'
import { previewSound } from '../../lib/sound'
import type { AppSettings } from '../../../../shared/ipc'
import { Button, CloseButton, Spinner, Switch, cx } from '../../ui'
import { Dialog, DialogPopup, dialogScrimClassName, dialogWizardClassName } from '../../ui-coss/dialog'
import { Slider } from '../../ui/Slider'
import '../../ui/Slider.css'
import { BrandMark } from '../sidebar/BrandMark'
import { openAddProjectPalette } from '../projects'
import { openInSystemBrowser, readToolchainStatus } from '../../lib/system-links'
import { PROVIDER_NAME } from '../settings/models/provider-auth'
import {
  clampStepIndex,
  isFirstStep,
  isLastStep,
  nextStepIndex,
  prevStepIndex,
  stepAt,
  stepIndexOf,
  stepProgress,
  themeChoiceOf,
  themePatch,
  ONBOARDING_STEPS,
  type OnboardingStepId,
  type OnboardingTheme
} from './onboarding-model'
import { onboardingText, type OnboardingText } from './onboarding-text'
import { OnboardingIllustration } from './OnboardingIllustration'
import { QuickConnect } from './QuickConnect'
import './onboarding.css'

export type OnboardingResult = 'done' | 'skip'

export interface OnboardingWizardProps {
  onClose: (result: OnboardingResult) => void
  initialStep?: OnboardingStepId
}

type PatchSettings = (patch: Partial<AppSettings>) => Promise<void>

const STEP_LABEL: Record<OnboardingStepId, keyof OnboardingText> = {
  welcome: 'stepWelcome',
  auth: 'stepAuth',
  alerts: 'stepAlerts',
  start: 'stepStart'
}

const GIT_DOWNLOAD_URL = 'https://git-scm.com/downloads'

function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function OnboardingWizard({ onClose, initialStep }: OnboardingWizardProps): ReactElement {
  const { lang } = useI18n()
  const text = onboardingText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const authReady = useStore((s) => s.authProviders.some((p) => p.status === 'ready'))
  const hasModels = useStore((s) => s.models.length > 0)

  const [index, setIndex] = useState(() => clampStepIndex(initialStep ? stepIndexOf(initialStep) : 0))
  const step = stepAt(index)
  const last = isLastStep(index)
  const progress = stepProgress(index)
  const authStep = step.id === 'auth'
  const popupRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // 四步共用一个滚动框：换一步要从头看起
  useLayoutEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0 }, [index])

  const renderStage = (id: OnboardingStepId): ReactElement | null => {
    if (id === 'auth') {
      return (
        <AuthStep
          text={text}
          onOpenSettings={() => {
            onClose('skip')
            useStore.getState().openSettings('models')
          }}
        />
      )
    }
    if (!settings) {
      return (
        <p className="v3-ob-desc" role="status">
          <Spinner /> {text.loading}
        </p>
      )
    }
    if (id === 'welcome') return <WelcomeStep text={text} settings={settings} patchSettings={patchSettings} />
    if (id === 'alerts') return <AlertsStep text={text} settings={settings} patchSettings={patchSettings} />
    return (
      <StartStep
        text={text}
        cwd={settings.cwd}
        ready={authReady || hasModels}
        onConnect={() => setIndex(stepIndexOf('auth'))}
        onChangeFolder={() => {
          onClose('done')
          openAddProjectPalette()
        }}
        onPick={(prompt) => {
          if (!(authReady || hasModels)) {
            setIndex(stepIndexOf('auth'))
            return
          }
          useStore.getState().insertIntoComposer(prompt)
          onClose('done')
        }}
        onInstallGit={() => {
          if (navigator.userAgent.includes('Windows')) {
            onClose('done')
            useStore.getState().openSettings('git')
          } else {
            openInSystemBrowser(GIT_DOWNLOAD_URL)
          }
        }}
      />
    )
  }

  return (
    // 跳过只认右上角的关闭按钮：误按 Esc 或点到外面不会丢掉引导；打开时焦点落在窗口本身
    <Dialog open onOpenChange={() => undefined}>
      <DialogPopup
        ref={popupRef}
        initialFocus={popupRef}
        aria-label={text.title}
        backdropClassName={dialogScrimClassName}
        className={cx(dialogWizardClassName, 'v3-ob-modal')}
      >
        <div className="v3-ob-dialog">
          <div className="v3-ob-shell">
            <aside className="v3-ob-rail">
              <div className="v3-ob-brand">
                <BrandMark size={22} decorative className="v3-ob-brand__mark" />
                <span className="v3-ob-brand__text">
                  <span className="v3-ob-brand__name">{text.brand}</span>
                  <span className="v3-ob-brand__tagline">{text.brandTagline}</span>
                </span>
              </div>
              <OnboardingIllustration
                step={step.id}
                text={text}
                light={settings?.theme === 'light'}
                soundOn={settings?.sound.enabled === true}
                volume={typeof settings?.sound.volume === 'number' ? settings.sound.volume : 0.4}
                authed={authReady}
              />
              <nav className="v3-ob-steps" aria-label={text.stepsLabel}>
                <ol className="v3-ob-steps__list">
                  {ONBOARDING_STEPS.map((entry, i) => {
                    const active = i === index
                    const done = entry.id === 'auth' ? authReady : i < index
                    return (
                      <li key={entry.id}>
                        <button
                          type="button"
                          className="v3-ob-step"
                          data-active={active ? '1' : '0'}
                          data-done={done ? '1' : '0'}
                          aria-current={active ? 'step' : undefined}
                          data-testid={`v3-ob-step-${entry.id}`}
                          onClick={() => setIndex(clampStepIndex(i))}
                        >
                          <span className="v3-ob-step__dot" aria-hidden="true">
                            {done && !active ? <Check size={12} /> : i + 1}
                          </span>
                          <span className="v3-ob-step__name">{text[STEP_LABEL[entry.id]]}</span>
                        </button>
                      </li>
                    )
                  })}
                </ol>
              </nav>
            </aside>

            <div className="v3-ob-pane">
              <div className="v3-ob-top">
                <CloseButton size="sm" aria-label={text.close} tooltip={text.close} data-testid="v3-ob-skip" onPress={() => onClose('skip')} />
              </div>
              <div ref={bodyRef} className="v3-ob-body">
                {ONBOARDING_STEPS.map((entry, i) => (
                  <div
                    key={entry.id}
                    className="v3-ob-stage"
                    data-step={entry.id}
                    data-active={i === index ? '1' : '0'}
                    aria-hidden={i === index ? undefined : true}
                    inert={i === index ? undefined : true}
                    data-testid={`v3-ob-panel-${entry.id}`}
                  >
                    {renderStage(entry.id)}
                  </div>
                ))}
              </div>
              <div className="v3-ob-foot">
                <span className="v3-ob-progress" data-testid="v3-ob-progress">
                  <span className="sr-only">
                    {text.stepOf.replace('{n}', String(progress.n)).replace('{total}', String(progress.total))}
                  </span>
                  {ONBOARDING_STEPS.map((entry, i) => (
                    <span key={entry.id} className="v3-ob-progress__dot" data-active={i === index ? '1' : '0'} aria-hidden="true" />
                  ))}
                </span>
                <span className="v3-ob-foot-actions">
                  {!isFirstStep(index) ? (
                    <Button variant="ghost" data-testid="v3-ob-back" onPress={() => setIndex(prevStepIndex(index))}>
                      {text.back}
                    </Button>
                  ) : null}
                  <Button
                    variant={authStep && !authReady ? 'secondary' : 'primary'}
                    data-testid={last ? 'v3-ob-done' : 'v3-ob-next'}
                    onPress={() => (last ? onClose('done') : setIndex(nextStepIndex(index)))}
                  >
                    {last ? text.start : authStep && !authReady ? text.later : text.next}
                    {!last ? <ArrowRight size={14} aria-hidden /> : null}
                  </Button>
                </span>
              </div>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  )
}

function StepHead({ title, desc }: { title: string; desc: string }): ReactElement {
  return (
    <header className="v3-ob-head">
      <h2 className="v3-ob-title">{title}</h2>
      <p className="v3-ob-desc">{desc}</p>
    </header>
  )
}

const THEMES: readonly OnboardingTheme[] = ['light', 'dark', 'oled']

const RADIO_STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/** 单选组照系统习惯：Tab 只停在选中的一项，方向键换一项并选上 */
function onRadioKeys(event: KeyboardEvent<HTMLElement>): void {
  const step = RADIO_STEP[event.key]
  if (!step) return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')]
  const next = items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]
  if (!next) return
  event.preventDefault()
  next.focus()
  next.click()
}

function WelcomeStep({ text, settings, patchSettings }: { text: OnboardingText; settings: AppSettings; patchSettings: PatchSettings }): ReactElement {
  const { lang, setLang } = useI18n()
  const theme = themeChoiceOf(settings)
  const themeLabel = (choice: OnboardingTheme): string =>
    choice === 'light' ? text.themeLight : choice === 'oled' ? text.themeOled : text.themeDark
  return (
    <div className="v3-ob-step-body">
      <StepHead title={text.welcomeTitle} desc={text.welcomeDesc} />
      <div className="v3-ob-field">
        <span className="v3-ob-label" id="v3-ob-lang-label">
          {text.langLabel}
        </span>
        <div className="v3-ob-seg" role="radiogroup" aria-labelledby="v3-ob-lang-label" onKeyDown={onRadioKeys}>
          {(['zh-CN', 'en-US'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={lang === value}
              tabIndex={lang === value ? 0 : -1}
              className="v3-ob-seg__item"
              data-testid={value === 'zh-CN' ? 'v3-ob-lang-zh' : 'v3-ob-lang-en'}
              onClick={() => {
                if (!isLang(value) || value === lang) return
                setLang(value)
                void patchSettings({ lang: value })
              }}
            >
              {value === 'zh-CN' ? '中文' : 'English'}
            </button>
          ))}
        </div>
      </div>
      <div className="v3-ob-field">
        <span className="v3-ob-label" id="v3-ob-theme-label">
          {text.themeLabel}
        </span>
        <div className="v3-ob-themes" role="radiogroup" aria-labelledby="v3-ob-theme-label" onKeyDown={onRadioKeys}>
          {THEMES.map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={theme === choice}
              tabIndex={theme === choice ? 0 : -1}
              className="v3-ob-theme"
              data-testid={`v3-ob-theme-${choice}`}
              onClick={() => {
                if (choice !== theme) void patchSettings(themePatch(choice))
              }}
            >
              <span className="v3-ob-theme__preview" data-scheme={choice} aria-hidden="true">
                <span className="v3-ob-theme__side">
                  <span className="v3-ob-theme__bar" />
                  <span className="v3-ob-theme__bar v3-ob-theme__bar--short" />
                  <span className="v3-ob-theme__bar" />
                </span>
                <span className="v3-ob-theme__main">
                  <span className="v3-ob-theme__bubble" />
                  <span className="v3-ob-theme__line" />
                  <span className="v3-ob-theme__line v3-ob-theme__line--short" />
                  <span className="v3-ob-theme__composer" />
                </span>
              </span>
              <span className="v3-ob-theme__label">
                <span className="v3-ob-theme__radio" aria-hidden="true">
                  {theme === choice ? <Check size={10} /> : null}
                </span>
                {themeLabel(choice)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function AuthStep({ text, onOpenSettings }: { text: OnboardingText; onOpenSettings: () => void }): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const providers = useStore((s) => s.authProviders)
  const ready = providers.filter((p) => p.status === 'ready')
  const names = ready.map((p) => (PROVIDER_NAME[p.id] ? t(PROVIDER_NAME[p.id]) : p.name))
  return (
    <div className="v3-ob-step-body">
      <StepHead title={text.authTitle} desc={text.authDesc} />
      {names.length > 0 ? (
        <p className="v3-ob-connected" role="status" data-testid="v3-ob-connected">
          <Check size={14} aria-hidden /> {text.authConnected.replace('{names}', names.join(lang === 'en-US' ? ', ' : '、'))}
        </p>
      ) : null}
      <QuickConnect text={text} />
      <p className="v3-ob-hint">
        {[text.authPrivacy, names.length === 0 ? text.authSkipHint : ''].filter(Boolean).join(lang === 'en-US' ? ' ' : '')}{' '}
        <Button variant="plain" size="sm" className="v3-ob-link" data-testid="v3-ob-open-models" onPress={onOpenSettings}>
          {text.authAllSettings}
        </Button>
      </p>
    </div>
  )
}

function AlertsStep({ text, settings, patchSettings }: { text: OnboardingText; settings: AppSettings; patchSettings: PatchSettings }): ReactElement {
  const sound = settings.sound
  const volume = typeof sound.volume === 'number' ? sound.volume : 0.4
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? volume
  return (
    <div className="v3-ob-step-body">
      <StepHead title={text.alertsTitle} desc={text.alertsDesc} />
      <div className="v3-ob-card">
        <div className="v3-ob-row">
          <span className="v3-ob-row__text">
            <span className="v3-ob-row__label">{text.soundEnable}</span>
            <span className="v3-ob-row__desc">{text.soundEnableDesc}</span>
          </span>
          <Switch
            aria-label={text.soundEnable}
            isSelected={sound.enabled}
            data-testid="v3-ob-sound-toggle"
            onChange={(next) => {
              void patchSettings({ sound: { ...sound, enabled: next } })
              if (next) previewSound('done', volume)
            }}
          />
        </div>
        <div className="v3-ob-row" data-disabled={sound.enabled ? undefined : '1'}>
          <span className="v3-ob-row__text">
            <span className="v3-ob-row__label">{text.soundVolume}</span>
            <span className="v3-ob-row__desc ui-num">{Math.round(shown * 100)}%</span>
          </span>
          <span className="v3-ob-row__control">
            <Slider
              className="v3-ob-slider"
              aria-label={text.soundVolume}
              minValue={0}
              maxValue={1}
              step={0.05}
              value={shown}
              isDisabled={!sound.enabled}
              data-testid="v3-ob-sound-volume"
              onChange={(next) => setDraft(next as number)}
              onChangeEnd={(next) => {
                setDraft(null)
                void patchSettings({ sound: { ...sound, volume: next as number } })
                previewSound('done', next as number)
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              isDisabled={!sound.enabled}
              data-testid="v3-ob-sound-try"
              onPress={() => previewSound('done', shown)}
            >
              <Play size={12} aria-hidden /> {text.soundTry}
            </Button>
          </span>
        </div>
      </div>
    </div>
  )
}

interface Example {
  id: string
  icon: ReactElement
  title: string
  desc: string
  prompt: string
}

function StartStep({
  text,
  cwd,
  ready,
  onConnect,
  onChangeFolder,
  onPick,
  onInstallGit
}: {
  text: OnboardingText
  cwd: string | undefined
  ready: boolean
  onConnect: () => void
  onChangeFolder: () => void
  onPick: (prompt: string) => void
  onInstallGit: () => void
}): ReactElement {
  const [gitMissing, setGitMissing] = useState(false)
  useEffect(() => {
    let alive = true
    void readToolchainStatus().then((tools) => {
      if (alive) setGitMissing(!tools.git.ok)
    }, () => undefined)
    return () => {
      alive = false
    }
  }, [])
  const examples: Example[] = [
    { id: 'explore', icon: <FileText size={16} />, title: text.exampleExploreTitle, desc: text.exampleExploreDesc, prompt: text.exampleExplorePrompt },
    { id: 'web', icon: <Globe size={16} />, title: text.exampleWebTitle, desc: text.exampleWebDesc, prompt: text.exampleWebPrompt },
    { id: 'sheet', icon: <BarChart3 size={16} />, title: text.exampleSheetTitle, desc: text.exampleSheetDesc, prompt: text.exampleSheetPrompt }
  ]
  return (
    <div className="v3-ob-step-body">
      <StepHead title={text.startTitle} desc={text.startDesc} />
      <div className="v3-ob-folder" data-testid="v3-ob-folder">
        <FolderOpen size={16} aria-hidden className="v3-ob-folder__icon" />
        <span className="v3-ob-folder__text">
          <span className="v3-ob-folder__label">{text.startFolder}</span>
          <span className="v3-ob-folder__name" title={cwd}>
            {cwd ? folderName(cwd) : text.startFolderNone}
          </span>
        </span>
        <Button variant="secondary" size="sm" data-testid="v3-ob-folder-change" onPress={onChangeFolder}>
          {text.startFolderChange}
        </Button>
      </div>
      <ul className="v3-ob-examples">
        {examples.map((example) => (
          <li key={example.id}>
            <button type="button" className="v3-ob-example" data-needs-model={ready ? undefined : '1'} data-testid={`v3-ob-example-${example.id}`} onClick={() => onPick(example.prompt)}>
              <span className="v3-ob-example__icon" aria-hidden="true">
                {example.icon}
              </span>
              <span className="v3-ob-example__text">
                <span className="v3-ob-example__title">{example.title}</span>
                <span className="v3-ob-example__desc">{example.desc}</span>
              </span>
              <ArrowRight size={14} aria-hidden className="v3-ob-example__go" />
            </button>
          </li>
        ))}
      </ul>
      {gitMissing ? (
        <p className="v3-ob-warn" data-testid="v3-ob-no-git">
          {text.startNoGit}
          <Button variant="plain" size="sm" className="v3-ob-link" data-testid="v3-ob-install-git" onPress={onInstallGit}>
            {text.startInstallGit}
          </Button>
        </p>
      ) : null}
      {!ready ? (
        <p className="v3-ob-warn" data-testid="v3-ob-no-model">
          {text.startNoModel}
          <Button variant="plain" size="sm" className="v3-ob-link" onPress={onConnect}>
            {text.startConnect}
          </Button>
        </p>
      ) : (
        <p className="v3-ob-hint">{text.startFolderHint}</p>
      )}
    </div>
  )
}
