export const FIAT_CURRENCIES = ['USD', 'CNY', 'EUR', 'JPY', 'HKD', 'GBP'] as const
export type FiatCurrency = typeof FIAT_CURRENCIES[number]
export const YUANSHI = 'YUANSHI'
export const CUSTOM_CURRENCY = 'CUSTOM'
export type UsageCurrency = FiatCurrency | typeof YUANSHI | typeof CUSTOM_CURRENCY
export const USAGE_CURRENCIES: readonly UsageCurrency[] = [...FIAT_CURRENCIES, YUANSHI, CUSTOM_CURRENCY]
export const CUSTOM_NAME_MAX = 12

export const DEFAULT_USD_RATES: Readonly<Record<FiatCurrency, number>> = { USD: 1, CNY: 7.1, EUR: 0.92, JPY: 150, HKD: 7.8, GBP: 0.79 }
export const YUANSHI_PER_CNY = 10

export interface CustomCurrency {
  name: string
  unitValue: number
  base: 'CNY' | 'USD'
}

export interface UsageCurrencySettings {
  currency: UsageCurrency
  rates?: Partial<Record<FiatCurrency, number>>
  custom?: CustomCurrency
}

const SYMBOL: Record<FiatCurrency, string> = { USD: '$', CNY: '¥', EUR: '€', JPY: 'JP¥', HKD: 'HK$', GBP: '£' }

function validRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e6
}

// Control and bidi-override characters would let a pasted name break or reorder the cost text around it.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

export function customCurrencyName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(UNSAFE_NAME_CHARS, '').trim()
  const length = Array.from(name).length
  return length >= 1 && length <= CUSTOM_NAME_MAX ? name : null
}

export function normalizeCustomCurrency(value: unknown): CustomCurrency | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const name = customCurrencyName(raw.name)
  if (!name || !validRate(raw.unitValue)) return undefined
  return { name, unitValue: raw.unitValue, base: raw.base === 'USD' ? 'USD' : 'CNY' }
}

export function normalizeUsageCurrency(value: unknown): UsageCurrencySettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const custom = normalizeCustomCurrency(raw.custom)
  let currency = USAGE_CURRENCIES.includes(raw.currency as UsageCurrency) ? raw.currency as UsageCurrency : 'USD'
  if (currency === CUSTOM_CURRENCY && !custom) currency = 'USD'
  const rates: Partial<Record<FiatCurrency, number>> = {}
  if (raw.rates && typeof raw.rates === 'object' && !Array.isArray(raw.rates)) {
    for (const code of FIAT_CURRENCIES) {
      const rate = (raw.rates as Record<string, unknown>)[code]
      if (code !== 'USD' && validRate(rate) && rate !== DEFAULT_USD_RATES[code]) rates[code] = rate
    }
  }
  if (currency === 'USD' && !Object.keys(rates).length && !custom) return undefined
  return { currency, ...(Object.keys(rates).length ? { rates } : {}), ...(custom ? { custom } : {}) }
}

// A CUSTOM choice whose definition went missing reads as USD rather than as a nameless unit.
function activeCurrency(settings: UsageCurrencySettings | undefined): UsageCurrency {
  const currency = settings?.currency ?? 'USD'
  return currency === CUSTOM_CURRENCY && !normalizeCustomCurrency(settings?.custom) ? 'USD' : currency
}

export function usdRate(settings: UsageCurrencySettings | undefined, code: FiatCurrency): number {
  if (code === 'USD') return 1
  const rate = settings?.rates?.[code]
  return validRate(rate) ? rate : DEFAULT_USD_RATES[code]
}

export function convertUsd(usd: number, settings: UsageCurrencySettings | undefined): number {
  const currency = activeCurrency(settings)
  if (currency === YUANSHI) return usd * usdRate(settings, 'CNY') * YUANSHI_PER_CNY
  if (currency === CUSTOM_CURRENCY) {
    const custom = settings!.custom!
    const unitUsd = custom.base === 'USD' ? custom.unitValue : custom.unitValue / usdRate(settings, 'CNY')
    return usd / unitUsd
  }
  return usd * usdRate(settings, currency)
}

function decimals(value: number, currency: UsageCurrency): number {
  const abs = Math.abs(value)
  if (currency === 'JPY' || currency === YUANSHI || currency === CUSTOM_CURRENCY) return abs > 0 && abs < 10 ? 1 : 0
  return abs > 0 && abs < 1 ? 3 : 2
}

export function formatMoney(usd: number, settings: UsageCurrencySettings | undefined, lang: string = 'zh-CN', compact = false): string {
  const currency = activeCurrency(settings)
  const value = convertUsd(Number.isFinite(usd) ? usd : 0, settings)
  const locale = lang === 'en-US' ? 'en-US' : 'zh-CN'
  const digits = decimals(value, currency)
  const number = compact && Math.abs(value) >= 10_000
    ? new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (currency === YUANSHI) return `${number} ${lang === 'en-US' ? 'Primogems' : '原石'}`
  if (currency === CUSTOM_CURRENCY) return `${number} ${settings!.custom!.name}`
  return `${SYMBOL[currency]}${number}`
}

export function currencyLabel(currency: UsageCurrency, lang: string = 'zh-CN', custom?: CustomCurrency): string {
  const en = lang === 'en-US'
  if (currency === CUSTOM_CURRENCY) {
    const unit = normalizeCustomCurrency(custom)
    if (!unit) return en ? 'Custom…' : '自定义…'
    const amount = unit.unitValue.toLocaleString(en ? 'en-US' : 'zh-CN', { maximumFractionDigits: 6 })
    if (en) return `${unit.name} (1 ${unit.name} = ${unit.base === 'USD' ? '$' : '¥'}${amount})`
    return `${unit.name}（1 ${unit.name} = ${amount} ${unit.base === 'USD' ? '美元' : '元'}）`
  }
  if (currency === YUANSHI) return lang === 'en-US' ? 'Primogems (1 = ¥0.1)' : '原石（1 原石 = 0.1 元）'
  return `${currency} ${SYMBOL[currency]}`
}
