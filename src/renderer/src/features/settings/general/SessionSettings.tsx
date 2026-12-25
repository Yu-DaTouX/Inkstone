import { useEffect, useState, type ReactElement } from 'react'
import type { PiRuntimePrefs, QueueMode } from '../../../../../shared/ipc'
import { suggestionInks } from '../../../../../shared/suggestion-ink'
import '../../suggestion-ink.css'
import { effectiveAutoArchiveDays } from '../../../../../shared/session-archive'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { generalText } from './general-text'
import { DetailPreview } from '../coss/demos'
import { SettingsCard, SettingsFold, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSubLine, SettingsSwitch, type ChoiceOption } from '../coss/kit'
import { settingsText } from '../settings-text'
import { ContextSettings } from '../context/ContextSettings'
import { PiRetryDetailRows, PiSessionGroups, PiShareDestinationGroup, usePiNativeSettings } from './PiNativeSettings'
import { piNativeText } from './pi-native-text'
import { UserAddressSetting } from './UserAddressSetting'
import { SubscriptionRequests } from './SubscriptionRequests'
import { TitleInstructionsSetting } from './TitleInstructionsSetting'

const ARCHIVE_OPTIONS = [0, 3, 7, 14, 30] as const
const RESPONSE_DETAILS = ['brief', 'standard', 'detailed'] as const
type ResponseDetailChoice = (typeof RESPONSE_DETAILS)[number]
const QUEUE_MODES: QueueMode[] = ['one-at-a-time', 'all']
const FOLLOW_SESSION = 'follow'
const TRANSLATE_TARGETS = ['auto', 'zh-Hans', 'zh-Hant', 'en', 'ja', 'ko'] as const
type TranslateTarget = (typeof TRANSLATE_TARGETS)[number]
const TRANSLATE_TARGET_NAMES: Record<Exclude<TranslateTarget, 'auto'>, string> = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어'
}
// 高级里的顶层设置数，折叠按钮旁显示
const ADVANCED_COUNT = 18

export function SessionSettings(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const labels = settingsText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)

  const archiveDays = effectiveAutoArchiveDays(settings)
  const subagentNotify = settings?.subagentNotify !== false
  const checkpoints = settings?.checkpointsEnabled !== false
  const loopAutoContinue = settings?.streamLoopAutoContinue !== false
  const quotaAutoResume = settings?.quotaAutoResume === true
  const promptSuggestions = settings?.promptSuggestions !== false
  const promptSuggestionsLocal = settings?.promptSuggestionsLocal === true
  const responseDetail: ResponseDetailChoice = settings?.responseDetail ?? 'standard'
  const responseDetailLabels: Record<ResponseDetailChoice, string> = {
    brief: text.responseDetailBrief,
    standard: text.responseDetailStandard,
    detailed: text.responseDetailDetailed
  }
  const models = useStore((s) => s.models)
  const session = useStore((s) => s.session)
  const autoRetry = useStore((s) => s.autoRetryEnabled)
  const setAutoRetry = useStore((s) => s.setAutoRetry)
  const setSteeringMode = useStore((s) => s.setSteeringMode)
  const setFollowUpMode = useStore((s) => s.setFollowUpMode)
  const [prefs, setPrefs] = useState<PiRuntimePrefs | null>(null)
  const translateService = settings?.translateService ?? 'bing'
  const piText = piNativeText(lang)
  const piNative = usePiNativeSettings(piText)

  useEffect(() => {
    let alive = true
    void window.yan.piRuntimePrefs().then((next) => {
      if (!alive) return
      setPrefs(next)
      useStore.setState({ autoRetryEnabled: next.autoRetry })
    })
    return () => {
      alive = false
    }
  }, [])

  const steeringMode = session?.steeringMode ?? prefs?.steeringMode ?? 'one-at-a-time'
  const followUpMode = session?.followUpMode ?? prefs?.followUpMode ?? 'one-at-a-time'
  const queueOptions = (prefix: string): ChoiceOption<QueueMode>[] =>
    QUEUE_MODES.map((value) => ({
      value,
      label: value === 'all' ? text.queueAll : text.queueOneAtATime,
      testId: `${prefix}-${value}`
    }))
  const archiveOptions: ChoiceOption[] = ARCHIVE_OPTIONS.map((value) => ({
    value: String(value),
    label: value === 0 ? text.archiveNever : text.archiveDays.replace('{n}', String(value)),
    testId: `v3-session-archive-${value}`
  }))
  const translateModelOptions: ChoiceOption[] = [
    { value: FOLLOW_SESSION, label: text.translateModelDefault },
    ...models.map((item) => ({ value: `${item.provider}/${item.id}`, label: item.name || item.id }))
  ]
  const translateTargetOptions: ChoiceOption<TranslateTarget>[] = TRANSLATE_TARGETS.map((value) => ({
    value,
    label: value === 'auto' ? text.translateTargetAuto : TRANSLATE_TARGET_NAMES[value]
  }))

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-session-settings">
      <SettingsCard title={labels.groupSessionGeneral}>
        <UserAddressSetting />
        <SettingsLine
          settingId="session-response-detail"
          label={text.sessionResponseDetail}
          description={text.sessionResponseDetailDesc}
          demo={
            <DetailPreview
              level={responseDetail}
              label={labels.demoDetailLabel}
              question={labels.demoDetailQuestion}
              sentences={[labels.demoDetailBrief, labels.demoDetailStandard, labels.demoDetailDetailed]}
            />
          }
          fill
          control={
            <SettingsSegmented
              label={text.sessionResponseDetail}
              value={responseDetail}
              options={RESPONSE_DETAILS.map((value) => ({
                value,
                label: responseDetailLabels[value],
                testId: `v3-session-response-detail-${value}`
              }))}
              onChange={(value) => void patchSettings({ responseDetail: value })}
            />
          }
        />
        <SettingsLine
          settingId="session-subagent-notify"
          label={text.sessionSubagentNotify}
          description={text.sessionSubagentNotifyDesc}
          control={
            <SettingsSwitch
              label={text.sessionSubagentNotify}
              checked={subagentNotify}
              onChange={(on) => void patchSettings({ subagentNotify: on })}
              testId="v3-session-subagent-notify"
            />
          }
        />
        <SettingsLine
          settingId="session-auto-archive"
          label={text.sessionAutoArchive}
          description={text.sessionAutoArchiveDesc}
          fill
          control={
            <SettingsSelect
              label={text.sessionAutoArchive}
              value={String(archiveDays)}
              options={archiveOptions}
              testId="v3-session-auto-archive"
              onChange={(value) => void patchSettings({ autoArchiveDays: Number(value) })}
            />
          }
        />
      </SettingsCard>

      <SubscriptionRequests />

      <SettingsFold label={labels.advanced} summary={labels.advancedCount.replace('{n}', String(ADVANCED_COUNT))} testId="v3-session-advanced">
        <ContextSettings piNative={piNative} lede={text.sessionContextLede} />

        <SettingsCard title={labels.groupSessionConversation}>
          <TitleInstructionsSetting />
          <SettingsLine
            settingId="session-checkpoints"
            label={text.sessionCheckpoints}
            description={text.sessionCheckpointsDesc}
            control={
              <SettingsSwitch
                label={text.sessionCheckpoints}
                checked={checkpoints}
                onChange={(on) => void patchSettings({ checkpointsEnabled: on })}
                testId="v3-session-checkpoints"
              />
            }
          />
          <SettingsLine
            settingId="session-prompt-suggestions"
            label={text.sessionPromptSuggestions}
            description={text.sessionPromptSuggestionsDesc}
            control={
              <SettingsSwitch
                label={text.sessionPromptSuggestions}
                checked={promptSuggestions}
                onChange={(on) => void patchSettings({ promptSuggestions: on })}
                testId="v3-session-prompt-suggestions"
              />
            }
            subOpen={promptSuggestions}
            sub={
              <>
                <SettingsSubLine
                  settingId="session-suggestion-ink"
                  label={text.sessionSuggestionInk}
                  control={
                    <div className="suggestion-ink-picker" role="radiogroup" aria-label={text.sessionSuggestionInk}>
                      {suggestionInks.map(color => {
                        const name = text[`ink_${color}`]
                        return <input key={color} type="radio" name="suggestion-ink" data-suggestion-ink={color} aria-label={name} title={name}
                          checked={(settings?.suggestionInk ?? 'green') === color} disabled={!promptSuggestions}
                          onChange={() => void patchSettings({ suggestionInk: color })} />
                      })}
                    </div>
                  }
                />
                <SettingsSubLine
                  settingId="session-prompt-suggestions-local"
                  label={text.sessionPromptSuggestionsLocal}
                  description={text.sessionPromptSuggestionsLocalDesc}
                  control={
                    <SettingsSwitch
                      label={text.sessionPromptSuggestionsLocal}
                      checked={promptSuggestionsLocal}
                      disabled={!promptSuggestions}
                      onChange={(on) => void patchSettings({ promptSuggestionsLocal: on })}
                      testId="v3-session-prompt-suggestions-local"
                    />
                  }
                />
              </>
            }
          />
          <SettingsLine
            settingId="session-quota-auto-resume"
            label={text.sessionQuotaAutoResume}
            description={text.sessionQuotaAutoResumeDesc}
            control={
              <SettingsSwitch
                label={text.sessionQuotaAutoResume}
                checked={quotaAutoResume}
                onChange={(on) => void patchSettings({ quotaAutoResume: on })}
                testId="v3-session-quota-auto-resume"
              />
            }
          />
        </SettingsCard>

        <SettingsCard title={labels.groupSessionThinking}>
          <SettingsLine
            settingId="session-thinking-display"
            label={text.sessionThinkingDisplay}
            description={text.sessionThinkingDisplayDesc}
            fill
            control={
              <SettingsSegmented
                label={text.sessionThinkingDisplay}
                value={settings?.thinkingDisplay === 'updates' ? 'updates' : 'summarized'}
                options={[
                  { value: 'summarized', label: text.thinkingDisplaySummarized, testId: 'v3-session-thinking-summarized' },
                  { value: 'updates', label: text.thinkingDisplayUpdates, testId: 'v3-session-thinking-updates' }
                ]}
                onChange={(value) => void patchSettings({ thinkingDisplay: value })}
              />
            }
          />
          <SettingsLine
            settingId="session-translate"
            label={text.translateService}
            description={text.translateServiceDesc}
            fill
            control={
              <SettingsSegmented
                label={text.translateService}
                value={translateService}
                options={[
                  { value: 'bing', label: text.translateServiceBing, testId: 'v3-session-translate-bing' },
                  { value: 'google', label: text.translateServiceGoogle, testId: 'v3-session-translate-google' },
                  { value: 'model', label: text.translateServiceModel, testId: 'v3-session-translate-model' }
                ]}
                onChange={(value) => void patchSettings({ translateService: value })}
              />
            }
            sub={
              <>
                {translateService === 'model' ? (
                  <SettingsSubLine
                    settingId="session-translate-model"
                    label={text.translateModel}
                    fill
                    control={
                      <SettingsSelect
                        label={text.translateModel}
                        value={settings?.translateModel || FOLLOW_SESSION}
                        options={translateModelOptions}
                        testId="v3-session-translate-model-select"
                        onChange={(value) => void patchSettings({ translateModel: value === FOLLOW_SESSION ? '' : value })}
                      />
                    }
                  />
                ) : null}
                <SettingsSubLine
                  settingId="session-translate-target"
                  label={text.translateTarget}
                  fill
                  control={
                    <SettingsSelect
                      label={text.translateTarget}
                      value={settings?.translateTarget ?? 'auto'}
                      options={translateTargetOptions}
                      testId="v3-session-translate-target"
                      onChange={(value) => void patchSettings({ translateTarget: value })}
                    />
                  }
                />
              </>
            }
          />
        </SettingsCard>

        <SettingsCard title={text.sessionDelivery}>
          <SettingsLine
            settingId="session-steering-mode"
            label={text.sessionSteeringMode}
            fill
            control={
              <SettingsSegmented
                label={text.sessionSteeringMode}
                value={steeringMode}
                options={queueOptions('v3-session-steering')}
                onChange={(value) => void setSteeringMode(value)}
              />
            }
          />
          <SettingsLine
            settingId="session-follow-up-mode"
            label={text.sessionFollowUpMode}
            fill
            control={
              <SettingsSegmented
                label={text.sessionFollowUpMode}
                value={followUpMode}
                options={queueOptions('v3-session-follow-up')}
                onChange={(value) => void setFollowUpMode(value)}
              />
            }
          />
          <SettingsLine
            settingId="session-queue-placement"
            label={text.sessionQueuePlacement}
            description={text.sessionQueuePlacementDesc}
            fill
            control={
              <SettingsSegmented
                label={text.sessionQueuePlacement}
                value={settings?.queuePlacement ?? 'side'}
                options={[
                  { value: 'side', label: text.queuePlacementSide, testId: 'v3-session-queue-placement-side' },
                  { value: 'above', label: text.queuePlacementAbove, testId: 'v3-session-queue-placement-above' }
                ]}
                onChange={(value) => void patchSettings({ queuePlacement: value })}
              />
            }
          />
        </SettingsCard>

        <SettingsCard title={labels.groupSessionRetry}>
          <SettingsLine
            settingId="session-auto-retry"
            label={text.sessionAutoRetry}
            description={text.sessionAutoRetryDesc}
            control={
              <SettingsSwitch
                label={text.sessionAutoRetry}
                checked={autoRetry}
                onChange={(on) => void setAutoRetry(on)}
                testId="v3-session-auto-retry"
              />
            }
            subOpen={autoRetry}
            sub={<PiRetryDetailRows state={piNative} text={piText} disabled={!autoRetry} />}
          />
          <SettingsLine
            settingId="session-loop-auto-continue"
            label={text.sessionLoopAutoContinue}
            description={text.sessionLoopAutoContinueDesc}
            control={
              <SettingsSwitch
                label={text.sessionLoopAutoContinue}
                checked={loopAutoContinue}
                onChange={(on) => void patchSettings({ streamLoopAutoContinue: on })}
                testId="v3-session-loop-auto-continue"
              />
            }
          />
        </SettingsCard>

        <PiSessionGroups state={piNative} text={piText} />
        <PiShareDestinationGroup title={labels.groupDataShare} />
      </SettingsFold>
    </section>
  )
}
