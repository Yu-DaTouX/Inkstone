import { useEffect, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { isImeComposing, ListBoxItem, Select, SettingRow, TextField } from '../../ui'
import {
  CUSTOM_CURRENCY,
  currencyLabel,
  customCurrencyName,
  DEFAULT_USD_RATES,
  formatMoney,
  normalizeUsageCurrency,
  USAGE_CURRENCIES,
  usdRate,
  YUANSHI,
  type CustomCurrency,
  type FiatCurrency,
  type UsageCurrency as Currency,
  type UsageCurrencySettings
} from '../../../../shared/currency'
import type { SettingsText } from '../settings/settings-text'

type Base = CustomCurrency['base']

function parseUnitValue(draft: string): number | null {
  const value = Number(draft.trim())
  return draft.trim() !== '' && Number.isFinite(value) && value > 0 && value < 1e6 ? value : null
}

export function UsageCurrency({ text }: { text: SettingsText }): ReactElement {
  const { lang } = useI18n()
  const current = useStore((s) => s.settings?.usageCurrency)
  const patchSettings = useStore((s) => s.patchSettings)
  const saved = current?.currency ?? 'USD'
  const savedCustom = current?.custom
  // Picking "Custom" before a valid definition exists cannot be saved yet, so the choice lives here until it can.
  const [picking, setPicking] = useState(false)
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
  const rate = rateCode ? usdRate(current, rateCode) : 1
  const [draft, setDraft] = useState(String(rate))
  useEffect(() => setDraft(String(rate)), [rate, rateCode])

  const name = customCurrencyName(nameDraft)
  const unitValue = parseUnitValue(valueDraft)
  const customDraft: CustomCurrency | null = name && unitValue !== null ? { name, unitValue, base } : null
  const nameError = touched && !name
  const valueError = touched && unitValue === null

  const save = (next: { currency?: Currency; rate?: number; custom?: CustomCurrency }): void => {
    const rates = { ...(current?.rates ?? {}) }
    if (rateCode && next.rate !== undefined) rates[rateCode] = next.rate
    const settings: UsageCurrencySettings = { currency: next.currency ?? saved, rates, custom: next.custom ?? savedCustom }
    void patchSettings({ usageCurrency: normalizeUsageCurrency(settings) })
  }

  const commitCustom = (nextBase: Base = base): void => {
    setTouched(true)
    const custom = name && unitValue !== null ? { name, unitValue, base: nextBase } : null
    if (!custom) return
    setPicking(false)
    if (saved === CUSTOM_CURRENCY && savedCustom?.name === custom.name && savedCustom.unitValue === custom.unitValue && savedCustom.base === custom.base) return
    save({ currency: CUSTOM_CURRENCY, custom })
  }

  const pick = (key: Currency): void => {
    if (key === CUSTOM_CURRENCY) {
      if (savedCustom) {
        setPicking(false)
        save({ currency: CUSTOM_CURRENCY })
      } else {
        setPicking(true)
        setTouched(false)
      }
      return
    }
    setPicking(false)
    save({ currency: key })
  }

  const commitRate = (): void => {
    const value = Number(draft)
    if (Number.isFinite(value) && value > 0 && value < 1e6) save({ rate: value })
    else setDraft(String(rate))
  }
  const onEnter = (commit: () => void) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' && !isImeComposing(event)) commit()
  }

  const preview = customDraft ? formatMoney(10, { currency: CUSTOM_CURRENCY, rates: current?.rates, custom: customDraft }, lang) : null
  const rateLabel = rateCode ? text.usageRate.replace('{code}', rateCode) : ''
  const unitName = name ?? (lang === 'en-US' ? 'unit' : '单位')
  return (
    <section className="usage-page-currency" data-testid="v3-usage-currency">
      <SettingRow label={text.usageCurrency} description={text.usageCurrencyDesc}>
        <Select className="usage-page-currency-control" aria-label={text.usageCurrency} selectedKey={currency} onSelectionChange={(key) => pick(String(key) as Currency)} data-testid="v3-usage-currency-select">
          {USAGE_CURRENCIES.map((code) => (
            <ListBoxItem key={code} id={code}>
              {currencyLabel(code, lang, code === CUSTOM_CURRENCY ? savedCustom : undefined)}
            </ListBoxItem>
          ))}
        </Select>
      </SettingRow>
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
        <SettingRow
          label={rateLabel}
          description={text.usageRateDesc.replace('{default}', String(DEFAULT_USD_RATES[rateCode])).replace('{sample}', formatMoney(1, currency === CUSTOM_CURRENCY ? { currency: 'CNY', rates: current?.rates } : current, lang))}
        >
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
        </SettingRow>
      ) : null}
    </section>
  )
}
