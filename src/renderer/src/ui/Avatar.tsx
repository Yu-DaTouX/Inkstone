import { useState } from 'react'
import { cx } from './cx'

export interface AvatarProps {
  name: string
  src?: string | undefined
  className?: string
}

export function avatarInitial(name: string): string {
  const first = Array.from(name.trim())[0] ?? ''
  return first.toLocaleUpperCase()
}

export function Avatar({ name, src, className }: AvatarProps) {
  return (
    <span className={cx('ui-avatar', className)} aria-hidden="true">
      {src ? <AvatarImage key={src} src={src} name={name} /> : avatarInitial(name)}
    </span>
  )
}

function AvatarImage({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? avatarInitial(name) : <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}
