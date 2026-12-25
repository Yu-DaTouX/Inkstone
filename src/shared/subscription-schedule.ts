export const subscriptions = ['openai-codex', 'anthropic'] as const
export type Subscription = typeof subscriptions[number]
export interface DailyRequest {
  enabled: boolean
  notifyReset: boolean
  autoRenew: boolean
  time: string
  model: string
}
export type SubscriptionSchedule = Record<Subscription, DailyRequest>

export const subscriptionDefaults = {
  'openai-codex': { model: 'gpt-6-luna', label: 'GPT-6 Luna' },
  anthropic: { model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }
}

export function subscriptionSchedule(value: unknown): SubscriptionSchedule {
  function row(provider: Subscription): DailyRequest {
    const raw = (value as Partial<SubscriptionSchedule> | undefined)?.[provider]
    const time = typeof raw?.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.time) ? raw.time : undefined
    const model = typeof raw?.model === 'string' && /^[a-zA-Z0-9][\w.-]{0,127}$/.test(raw.model) ? raw.model : undefined
    return {
      enabled: raw?.enabled === true && !!time && !!model,
      notifyReset: raw?.notifyReset === true,
      autoRenew: raw?.autoRenew === true && !!model,
      time: time ?? '08:00',
      model: model ?? subscriptionDefaults[provider].model
    }
  }
  return { 'openai-codex': row('openai-codex'), anthropic: row('anthropic') }
}
