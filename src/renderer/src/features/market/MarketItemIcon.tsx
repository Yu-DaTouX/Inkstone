import type { ReactElement } from 'react'
import type { MarketItem } from '../../../../shared/market'
import { SiteIcon } from '../../ui/SiteIcon'
import { BrandMark } from '../sidebar/BrandMark'
import { useMarketBrandIcon } from './market-brand-icon'

export function MarketItemIcon({ item, size = 'md' }: { item: MarketItem; size?: 'md' | 'lg' }): ReactElement {
  const { src, tone, isInkstoneNative } = useMarketBrandIcon(item)
  const cls = size === 'lg' ? 'market-brand-icon market-brand-icon--lg' : 'market-brand-icon'

  if (isInkstoneNative) {
    return (
      <span className={`${cls} market-brand-icon--native`} aria-hidden="true">
        <BrandMark size={size === 'lg' ? 24 : 18} decorative />
      </span>
    )
  }

  return (
    <SiteIcon
      name={item.name}
      src={src}
      tone={tone}
      className={cls}
    />
  )
}
