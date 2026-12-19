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

/** 从公开汇率源取到的「1 美元 = 多少」；date 是汇率源给的日期（YYYY-MM-DD） */
export interface LiveUsdRates {
  date: string
  rates: Partial<Record<FiatCurrency, number>>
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
      if (code !== 'USD' && validRate(rate)) rates[code] = rate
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

// 用户自己填的汇率优先，其次是联网取到的，都没有才用内置值
export function usdRate(settings: UsageCurrencySettings | undefined, code: FiatCurrency, live?: LiveUsdRates | null): number {
  if (code === 'USD') return 1
  const rate = settings?.rates?.[code]
  if (validRate(rate)) return rate
  const fetched = live?.rates[code]
  return validRate(fetched) ? fetched : DEFAULT_USD_RATES[code]
}

export function rateSource(settings: UsageCurrencySettings | undefined, code: FiatCurrency, live?: LiveUsdRates | null): 'manual' | 'live' | 'builtin' {
  if (code === 'USD' || validRate(settings?.rates?.[code])) return code === 'USD' ? 'builtin' : 'manual'
  return validRate(live?.rates[code]) ? 'live' : 'builtin'
}

/** 当前货币要用到哪一种汇率；美元或美元基准的自定义单位不用联网取 */
export function neededRate(settings: UsageCurrencySettings | undefined): FiatCurrency | null {
  const currency = activeCurrency(settings)
  if (currency === YUANSHI) return 'CNY'
  if (currency === CUSTOM_CURRENCY) return settings?.custom?.base === 'USD' ? null : 'CNY'
  return currency === 'USD' ? null : currency
}

export function parseLiveUsdRates(value: unknown): LiveUsdRates | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.base !== undefined && raw.base !== 'USD') return null
  if (typeof raw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) return null
  if (!raw.rates || typeof raw.rates !== 'object' || Array.isArray(raw.rates)) return null
  const rates: Partial<Record<FiatCurrency, number>> = {}
  for (const code of FIAT_CURRENCIES) {
    const rate = (raw.rates as Record<string, unknown>)[code]
    if (code !== 'USD' && validRate(rate)) rates[code] = rate
  }
  return Object.keys(rates).length ? { date: raw.date, rates } : null
}

export function convertUsd(usd: number, settings: UsageCurrencySettings | undefined, live?: LiveUsdRates | null): number {
  const currency = activeCurrency(settings)
  if (currency === YUANSHI) return usd * usdRate(settings, 'CNY', live) * YUANSHI_PER_CNY
  if (currency === CUSTOM_CURRENCY) {
    const custom = settings!.custom!
    const unitUsd = custom.base === 'USD' ? custom.unitValue : custom.unitValue / usdRate(settings, 'CNY', live)
    return usd / unitUsd
  }
  return usd * usdRate(settings, currency, live)
}

function decimals(value: number, currency: UsageCurrency): number {
  const abs = Math.abs(value)
  if (currency === 'JPY' || currency === YUANSHI || currency === CUSTOM_CURRENCY) return abs > 0 && abs < 10 ? 1 : 0
  return abs > 0 && abs < 1 ? 3 : 2
}

export function formatMoney(usd: number, settings: UsageCurrencySettings | undefined, lang: string = 'zh-CN', compact = false, live?: LiveUsdRates | null): string {
  const currency = activeCurrency(settings)
  const value = convertUsd(Number.isFinite(usd) ? usd : 0, settings, live)
  const locale = lang === 'en-US' ? 'en-US' : 'zh-CN'
  const digits = decimals(value, currency)
  const number = compact && Math.abs(value) >= 10_000
    ? new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (currency === YUANSHI) return `${number} ${lang === 'en-US' ? 'Primogems' : '原石'}`
  if (currency === CUSTOM_CURRENCY) return `${number} ${settings!.custom!.name}`
  return `${SYMBOL[currency]}${number}`
}

/** 大数字旁小下拉里用的短名 */
export function currencyShortLabel(currency: UsageCurrency, lang: string = 'zh-CN', custom?: CustomCurrency): string {
  if (currency === CUSTOM_CURRENCY) return normalizeCustomCurrency(custom)?.name ?? (lang === 'en-US' ? 'Custom…' : '自定义…')
  if (currency === YUANSHI) return lang === 'en-US' ? 'Primogems' : '原石'
  return currency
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
