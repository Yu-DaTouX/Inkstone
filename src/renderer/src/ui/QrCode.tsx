import { lazy, Suspense } from 'react'
import { cx } from './cx'

const LazyQrCodeSvg = lazy(() => import('qrcode.react').then((m) => ({ default: m.QRCodeSVG })))

export interface QrCodeProps {
  value: string
  size?: number
  level?: 'L' | 'M' | 'Q' | 'H'
  marginSize?: number
  title?: string
  className?: string
}

export function QrCode({ value, size = 144, level = 'M', marginSize = 2, title, className }: QrCodeProps) {
  return (
    <span className={cx('ui-qr', className)} role={title ? 'img' : undefined} aria-label={title}>
      <Suspense fallback={<span style={{ display: 'inline-block', width: size, height: size }} aria-hidden="true" />}>
        <LazyQrCodeSvg
          value={value}
          size={size}
          level={level}
          marginSize={marginSize}
          bgColor="transparent"
          fgColor="currentColor"
          aria-hidden="true"
        />
      </Suspense>
    </span>
  )
}
