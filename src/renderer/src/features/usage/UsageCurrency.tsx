import { useEffect, useState, type KeyboardEvent, type ReactElement } from 'react'
import { create } from 'zustand'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, isImeComposing, ListBoxItem, Select, SettingRow, TextField } from '../../ui'
import {
  CUSTOM_CURRENCY,
  currencyShortLabel,
  customCurrencyName,
  formatMoney,
  neededRate,
  normalizeUsageCurrency,
  rateSource,
  USAGE_CURRENCIES,
  usdRate,
  YUANSHI,
  type CustomCurrency,
  type FiatCurrency,
  type UsageCurrency as Currency,
  type UsageCurrencySettings
} from '../../../../shared/currency'
import type { SettingsText } from '../settings/settings-text'
import { useLiveRates } from './live-rates'

type Base = CustomCurrency['base']

function parseUnitValue(draft: string): number | null {
  const value = Number(draft.trim())
  return draft.trim() !== '' && Number.isFinite(value) && value > 0 && value < 1e6 ? value : null
}

// 选「自定义…」但还没填好定义时存不了，这个临时选择在大数字旁的小下拉和下面的定义区之间共用
const usePicking = create<{ picking: boolean; set(picking: boolean): void }>((set) => ({ picking: false, set: (picking) => set({ picking }) }))

function saveCurrency(current: UsageCurrencySettings | undefined, next: { currency?: Currency; rates?: UsageCurrencySettings['rates']; custom?: CustomCurrency }): void {
  const settings: UsageCurrencySettings = { currency: next.currency ?? current?.currency ?? 'USD', rates: next.rates ?? current?.rates, custom: next.custom ?? current?.custom }
  void useStore.getState().patchSettings({ usageCurrency: normalizeUsageCurrency(settings) })
}

/** 大数字旁的小下拉 */
export function CurrencyPicker({ text }: { text: SettingsText }): ReactElement {
  const { lang } = useI18n()
  const current = useStore((s) => s.settings?.usageCurrency)
  const picking = usePicking((s) => s.picking)
  const setPicking = usePicking((s) => s.set)
  const saved = current?.currency ?? 'USD'
  const savedCustom = current?.custom
  const pick = (key: Currency): void => {
    if (key === CUSTOM_CURRENCY && !savedCustom) {
      setPicking(true)
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="v3-usage-custom-name"] input')?.focus())
      return
    }
    setPicking(false)
    saveCurrency(current, { currency: key })
  }
  return (
    <Select
      size="sm"
      className="usage-currency-pick"
      aria-label={text.usageCurrency}
      selectedKey={picking ? CUSTOM_CURRENCY : saved}
      onSelectionChange={(key) => pick(String(key) as Currency)}
      data-testid="v3-usage-currency-select"
    >
      {USAGE_CURRENCIES.map((code) => (
        <ListBoxItem key={code} id={code}>
          {currencyShortLabel(code, lang, code === CUSTOM_CURRENCY ? savedCustom : undefined)}
        </ListBoxItem>
      ))}
    </Select>
  )
}

/** 选了要换算的货币时，在页面底部显示汇率和自定义单位的定义 */
export function UsageCurrency({ text }: { text: SettingsText }): ReactElement | null {
  const { lang } = useI18n()
  const current = useStore((s) => s.settings?.usageCurrency)
  const saved = current?.currency ?? 'USD'
  const savedCustom = current?.custom
  const picking = usePicking((s) => s.picking)
  const setPicking = usePicking((s) => s.set)
  const currency: Currency = picking ? CUSTOM_CURRENCY : saved
  const [nameDraft, setNameDraft] = useState(savedCustom?.name ?? '')
  const [valueDraft, setValueDraft] = useState(savedCustom ? String(savedCustom.unitValue) : '')
  const [base, setBase] = useState<Base>(savedCustom?.base ?? 'CNY')
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    if (!savedCustom) return
    setNameDraft(savedCustom.name)
    setValueDraft(String(savedCustom.unitValue))
    setBase(savedCustom.base)
  }, [savedCustom?.name, savedCustom?.unitValue, savedCustom?.base])

  const rateCode: FiatCurrency | null = currency === YUANSHI || (currency === CUSTOM_CURRENCY && base === 'CNY') ? 'CNY' : currency === 'USD' || currency === CUSTOM_CURRENCY ? null : currency
  const live = useLiveRates(rateCode !== null || neededRate(current) !== null)
  const rate = rateCode ? usdRate(current, rateCode, live) : 1
  const autoRate = rateCode ? usdRate(current?.rates ? { ...current, rates: {} } : current, rateCode, live) : 1
  const source = rateCode ? rateSource(current, rateCode, live) : 'builtin'
  const [draft, setDraft] = useState(String(rate))
  useEffect(() => setDraft(String(rate)), [rate, rateCode])

  const name = customCurrencyName(nameDraft)
  const unitValue = parseUnitValue(valueDraft)
  const customDraft: CustomCurrency | null = name && unitValue !== null ? { name, unitValue, base } : null
  const nameError = !name && (touched || nameDraft.trim() !== '')
  const valueError = touched && unitValue === null

  const save = (next: { currency?: Currency; rate?: number | null; custom?: CustomCurrency }): void => {
    const rates = { ...(current?.rates ?? {}) }
    if (rateCode && next.rate === null) delete rates[rateCode]
    else if (rateCode && typeof next.rate === 'number') rates[rateCode] = next.rate
    saveCurrency(current, { currency: next.currency, rates, custom: next.custom })
  }

  const commitCustom = (nextBase: Base = base): void => {
    setTouched(true)
    const custom = name && unitValue !== null ? { name, unitValue, base: nextBase } : null
    if (!custom) return
    setPicking(false)
    if (saved === CUSTOM_CURRENCY && savedCustom?.name === custom.name && savedCustom.unitValue === custom.unitValue && savedCustom.base === custom.base) return
    save({ currency: CUSTOM_CURRENCY, custom })
  }

  const commitRate = (): void => {
    const value = Number(draft)
    if (!(Number.isFinite(value) && value > 0 && value < 1e6)) setDraft(String(rate))
    else if (value === autoRate) save({ rate: null })
    else if (value !== rate) save({ rate: value })
  }
  const onEnter = (commit: () => void) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' && !isImeComposing(event)) commit()
  }

  const preview = customDraft ? formatMoney(10, { currency: CUSTOM_CURRENCY, rates: current?.rates, custom: customDraft }, lang, false, live) : null
  const rateLabel = rateCode ? text.usageRate.replace('{code}', rateCode) : ''
  const unitName = name ?? (lang === 'en-US' ? 'unit' : '单位')
  if (currency !== CUSTOM_CURRENCY && !rateCode) return null
  const rateDesc = source === 'live' && live
    ? text.usageRateLive.replace('{date}', live.date)
    : source === 'manual'
      ? text.usageRateManual.replace('{auto}', String(autoRate))
      : text.usageRateBuiltin.replace('{default}', String(autoRate))
  return (
    <section className="usage-page-currency" data-testid="v3-usage-currency">
      {currency === CUSTOM_CURRENCY ? (
        <>
          <SettingRow label={text.usageCustomName} description={text.usageCustomNameDesc} indent>
            <TextField
              className="usage-page-currency-control"
              aria-label={text.usageCustomName}
              value={nameDraft}
              placeholder={text.usageCustomPlaceholder}
              maxLength={24}
              onChange={setNameDraft}
              onBlur={() => commitCustom()}
              onKeyDown={onEnter(() => commitCustom())}
              isInvalid={nameError}
              errorMessage={nameError ? text.usageCustomNameError : undefined}
              data-testid="v3-usage-custom-name"
            />
          </SettingRow>
          <SettingRow
            label={text.usageCustomValue}
            indent
            description={
              <span className="usage-page-custom-preview" data-testid="v3-usage-custom-preview" data-state={valueError ? 'error' : customDraft ? 'ok' : 'idle'}>
                {valueError ? text.usageCustomValueError : preview ? text.usageCustomPreview.replace('{sample}', preview) : touched ? text.usageCustomUnsaved : text.usageCustomPreview.replace('{sample}', '—')}
              </span>
            }
          >
            <div className="usage-page-custom-rate">
              <span className="usage-page-custom-eq" title={unitName}>1 {unitName} =</span>
              <TextField
                className="usage-page-custom-value"
                aria-label={text.usageCustomValueLabel.replace('{name}', unitName)}
                value={valueDraft}
                inputMode="decimal"
                placeholder="1"
                onChange={setValueDraft}
                onBlur={() => commitCustom()}
                onKeyDown={onEnter(() => commitCustom())}
                isInvalid={valueError}
                data-testid="v3-usage-custom-value"
              />
              <Select
                className="usage-page-custom-base"
                aria-label={text.usageCustomBase}
                selectedKey={base}
                onSelectionChange={(key) => {
                  const next = String(key) === 'USD' ? 'USD' : 'CNY'
                  setBase(next)
                  if (customDraft) commitCustom(next)
                }}
                data-testid="v3-usage-custom-base"
              >
                <ListBoxItem id="CNY">{text.usageCustomBaseCNY}</ListBoxItem>
                <ListBoxItem id="USD">{text.usageCustomBaseUSD}</ListBoxItem>
              </Select>
            </div>
          </SettingRow>
        </>
      ) : null}
      {rateCode ? (
        <SettingRow label={rateLabel} description={<span data-testid="v3-usage-rate-source" data-source={source}>{rateDesc}</span>}>
          <div className="usage-page-rate">
            <TextField
              className="usage-page-currency-control"
              aria-label={rateLabel}
              value={draft}
              inputMode="decimal"
              onChange={setDraft}
              onBlur={commitRate}
              onKeyDown={onEnter(commitRate)}
              data-testid="v3-usage-rate"
            />
            {source === 'manual' ? (
              <Button size="sm" variant="ghost" onPress={() => save({ rate: null })} data-testid="v3-usage-rate-auto">{text.usageRateAuto}</Button>
            ) : null}
          </div>
        </SettingRow>
      ) : null}
    </section>
  )
}
