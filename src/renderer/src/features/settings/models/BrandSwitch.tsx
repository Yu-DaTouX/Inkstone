import type { ReactElement } from 'react'
import { SegmentedControl } from '../../../ui'
import { Check } from '../../../ui/icons'
import { BRAND_AXES, axesOf, axisLabel, optionLabel, pickVariant, variantOf, type BrandAxis, type BrandVariant, type ProviderBrand } from './provider-brands'

function optionReady(brand: ProviderBrand, current: BrandVariant, axis: BrandAxis, option: string, ready: ReadonlySet<string>): boolean {
  const earlier = BRAND_AXES.slice(0, BRAND_AXES.indexOf(axis))
  return brand.variants.some((v) => v[axis] === option && earlier.every((a) => v[a] === current[a]) && ready.has(v.id))
}

// 同一家的订阅/Key、套餐、区域用分段切换；已连上的那项带一个勾
export function BrandSwitch({
  brand,
  value,
  ready,
  lang,
  name,
  disabled,
  testId,
  onChange
}: {
  brand: ProviderBrand
  value: string
  ready: ReadonlySet<string>
  lang: string
  name: string
  disabled?: boolean
  testId?: string
  onChange: (variantId: string) => void
}): ReactElement | null {
  const current = variantOf(value)
  if (!current) return null
  const axes = axesOf(brand, current)
  if (axes.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={testId}>
      {axes.map(({ axis, value: selected, options }) => (
        <SegmentedControl
          key={axis}
          label={`${name} · ${axisLabel(axis, lang)}`}
          value={selected}
          isDisabled={disabled}
          options={options.map((option) => ({
            value: option,
            label: optionLabel(option, lang),
            icon: optionReady(brand, current, axis, option, ready) ? <Check size={12} /> : undefined,
            testId: testId ? `${testId}-${option}` : undefined
          }))}
          onChange={(option) => onChange(pickVariant(brand, current, axis, option, lang).id)}
        />
      ))}
    </div>
  )
}
