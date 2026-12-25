import type { ReactElement } from 'react'
import { subscriptionDefaults, subscriptionSchedule, subscriptions, type DailyRequest } from '../../../../../shared/subscription-schedule'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Bell, Clock, RefreshCw } from '../../../ui/icons'
import { Input, SettingsCard, SettingsSelect, SettingsSwitch } from '../coss/kit'
import './SubscriptionRequests.css'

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
        ? 'While Inkstone is running, daily and renewal requests send “ping” using subscription quota. Times are local. Missed requests are skipped.'
        : '砚运行时按本地时间执行，错过不补发。定时请求和自动续窗会发送「ping」，消耗订阅额度。'}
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
        const daily = en ? 'Daily request' : '每日定时请求'
        function option(key: keyof Pick<DailyRequest, 'enabled' | 'notifyReset' | 'autoRenew'>, title: string, id: string, Icon: typeof Clock, extra?: ReactElement) {
          return (
            <div className="subscription-option" data-on={row[key]} data-option={key}>
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <Icon className="subscription-symbol size-4 shrink-0 text-muted-foreground" aria-hidden />
                {title}
              </span>
              {extra}
              <SettingsSwitch label={`${label} ${title}`} checked={row[key]} onChange={(on) => update({ [key]: on })} testId={`${id}-${provider}`} />
            </div>
          )
        }
        return (
          <div key={provider} role="group" aria-label={label} className="subscription-provider px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-4">
              <strong className="text-sm font-semibold">{label}</strong>
              <div className="min-w-0 w-60 [&>*]:w-full">
                <SettingsSelect label={`${label} ${en ? 'model' : '模型'}`} value={row.model}
                  options={Array.from(choices, ([value, name]) => ({ value, label: name }))}
                  onChange={(model) => update({ model })} />
              </div>
            </div>
            {option('enabled', daily, 'daily-request', Clock,
              <Input nativeInput type="time" size="sm" className="w-auto tabular-nums" key={row.time} defaultValue={row.time}
                aria-label={`${label} ${en ? 'daily time' : '每日时间'}`}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== 'Escape') return
                  event.preventDefault()
                  event.stopPropagation()
                  const input = event.currentTarget
                  if (event.key === 'Enter' && input.value && input.value !== row.time) {
                    update({ time: input.value })
                  } else {
                    input.value = row.time
                    input.blur()
                  }
                }}
                onBlur={(event) => {
                  const input = event.currentTarget
                  if (!input.value) input.value = row.time
                  else if (input.value !== row.time) update({ time: input.value })
                }} />
            )}
            {option('notifyReset', en ? 'Notify on 5-hour reset' : '5 小时额度刷新时通知', 'notify-reset', Bell)}
            {option('autoRenew', en ? 'Auto-start the next 5-hour window' : '自动续下一个 5 小时窗口', 'auto-renew', RefreshCw)}
            <p className="m-0 ps-6 text-xs text-muted-foreground">
              {en ? 'Skip renewal if the new window is in use or quota is exhausted.' : '新窗口已有用量或额度耗尽时，跳过续窗。'}
            </p>
          </div>
        )
      })}
    </SettingsCard>
  )
}
