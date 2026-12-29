import { useEffect, useState, type JSX, type ReactNode } from 'react'
import { motionMs, usePresence } from '../../ui/motion-hooks'
import './ButtonSlot.css'

/** 输入框右下角来去的按钮：进出都带宽度和淡入淡出，退场时留住最后的内容 */
export function ButtonSlot({ children }: { children: ReactNode }): JSX.Element | null {
  const open = !!children
  const { present, closing, entering } = usePresence(open)
  const [held, setHeld] = useState(children)
  if (open && held !== children) setHeld(children)
  // 进场属性留着会一直裁掉按钮的焦点环和上方的停止键
  const [settled, setSettled] = useState(true)
  const [wasEntering, setWasEntering] = useState(entering)
  if (wasEntering !== entering) {
    setWasEntering(entering)
    setSettled(!entering)
  }
  useEffect(() => {
    if (settled) return undefined
    const timer = window.setTimeout(() => setSettled(true), motionMs('base'))
    return () => window.clearTimeout(timer)
  }, [settled])
  if (!present) return null
  return (
    <span className="composer-slot" data-entering={entering && !settled ? '' : undefined} data-closing={closing ? '' : undefined} inert={closing}>
      <span className="composer-slot__inner">{open ? children : held}</span>
    </span>
  )
}
