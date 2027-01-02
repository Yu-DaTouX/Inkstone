import type { JSX } from 'react'
import { useT } from '../../i18n'
import { Badge } from '../../ui'
import type { UIMessageImage } from '../../../../shared/ipc'
import { MessageImage } from './Image'
import { Icon } from './Icon'

// 文件名可能比缩略图还宽；全名在 alt 里
const shortLabel = (label: string): string => label.length > 14 ? `${label.slice(0, 13)}…` : label

export function UserImages({ images, labels, showLabels }: { images: readonly UIMessageImage[]; labels: readonly string[]; showLabels: boolean }): JSX.Element {
  const t = useT()
  const items = images.map((image, i) => {
    const src = image.data ? `data:${image.mimeType};base64,${image.data}` : image.url
    return src ? { src, alt: labels[i] ?? '' } : null
  })
  const gallery = items.filter((image) => image !== null)
  return (
    <div className="v3-user-images">
      {items.map((image, i) => (
        <div key={i} className="v3-user-image">
          {image ? <MessageImage {...image} gallery={gallery} className="v3-img-thumb" /> :
            <div className="v3-img-missing"><Icon name="image" size={12} /><span>{t('chat.imageMissing')}</span></div>}
          {showLabels ? <Badge tone="accent" className="v3-user-image-ref">{shortLabel(labels[i] ?? '')}</Badge> : null}
        </div>
      ))}
    </div>
  )
}
