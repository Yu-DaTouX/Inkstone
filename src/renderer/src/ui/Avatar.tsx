import { useEffect, useState } from 'react'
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

const IMAGE_RETRIES = 3

function AvatarImage({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!failed || attempt >= IMAGE_RETRIES) return undefined
    const timer = window.setTimeout(() => {
      setAttempt((value) => value + 1)
      setFailed(false)
    }, 5_000 * 2 ** attempt)
    return () => window.clearTimeout(timer)
  }, [failed, attempt])
  return failed
    ? avatarInitial(name)
    : <img key={attempt} src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}
