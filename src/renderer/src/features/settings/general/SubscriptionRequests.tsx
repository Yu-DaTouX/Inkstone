import type { ReactElement } from 'react'
import { subscriptionDefaults, subscriptionSchedule, subscriptions, type DailyRequest } from '../../../../../shared/subscription-schedule'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Input, SettingsCard, SettingsLine, SettingsSelect, SettingsSwitch } from '../coss/kit'

let saves = Promise.resolve()

export function SubscriptionRequests(): ReactElement {
  const en = useI18n().lang === 'en-US'
  const models = useStore((s) => s.models)
  const schedule = subscriptionSchedule(useStore((s) => s.settings?.subscriptionSchedule))
  return (
    <SettingsCard
      settingId="session-subscription-schedule"
      title={en ? 'Scheduled subscription requests' : '订阅定时请求'}
      description={en
        ? 'While Inkstone is running, send “ping” once daily at local time using the signed-in subscription. Missed requests are skipped. This uses quota; the provider controls the 5-hour window.'
        : '每天按本地时间用已登录的订阅发送一次「ping」。砚未运行时跳过，不补发。请求会消耗额度，5 小时窗口是否刷新由服务商决定。'}
    >
      {subscriptions.map((provider) => {
        const label = provider === 'anthropic' ? 'Claude' : 'GPT'
        const row = schedule[provider]
        const preset = subscriptionDefaults[provider]
        const choices = new Map([[preset.model, preset.label]])
        for (const model of models) {
          if (model.provider === provider && !choices.has(model.id)) choices.set(model.id, model.name || model.id)
        }
        if (!choices.has(row.model)) choices.set(row.model, row.model)
        const update = (patch: Partial<DailyRequest>): void => {
          saves = saves.then(async () => {
            const state = useStore.getState()
            const current = subscriptionSchedule(state.settings?.subscriptionSchedule)
            await state.patchSettings({ subscriptionSchedule: { ...current, [provider]: { ...current[provider], ...patch } } })
          }).catch(() => undefined)
        }
        return (
          <SettingsLine key={provider} label={label}
            control={<SettingsSwitch label={label} checked={row.enabled} onChange={(enabled) => update({ enabled })} testId={`daily-request-${provider}`} />}
            actions={<>
              <Input nativeInput type="time" size="sm" className="w-auto" key={row.time} defaultValue={row.time}
                aria-label={`${label} ${en ? 'daily time' : '每日时间'}`}
                onBlur={(event) => {
                  const input = event.currentTarget
                  if (!input.value) input.value = row.time
                  else if (input.value !== row.time) update({ time: input.value })
                }} />
              <SettingsSelect label={`${label} ${en ? 'model' : '模型'}`} value={row.model}
                options={Array.from(choices, ([value, name]) => ({ value, label: name }))}
                onChange={(model) => update({ model })} />
            </>}
          />
        )
      })}
    </SettingsCard>
  )
}
