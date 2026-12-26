import { useState, type CSSProperties, type ReactNode } from 'react'
import { Eye } from '../ui/icons'
import { cn } from './cn'

const LEVELS = [0.1, 0.17, 0.26, 0.38]

// 图案只由格数决定，不取自被遮内容：DOM 里的马赛克不能用来反推或比对原文
function mosaicCells(cols: number, rows: number): { level: number; delay: number }[] {
  let seed = (cols * 73856093) ^ (rows * 19349663)
  const next = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return Array.from({ length: cols * rows }, () => ({ level: LEVELS[Math.floor(next() * LEVELS.length)], delay: Math.floor(next() * 10) }))
}

export function Mosaic({ cols, rows, className }: { cols: number; rows: number; className?: string }): ReactNode {
  const cells = mosaicCells(cols, rows)
  return (
    <svg className={cn('block', className)} viewBox={`0 0 ${cols} ${rows}`} preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
      {cells.map((cell, index) => (
        <rect
          key={index}
          x={(index % cols) + 0.06}
          y={Math.floor(index / cols) + 0.06}
          width={0.88}
          height={0.88}
          fill="currentColor"
          style={{ '--cell': cell.level, '--d': cell.delay } as CSSProperties}
          className="opacity-(--cell) transition-opacity delay-[calc(var(--d)*22ms)] duration-150 group-hover/private:opacity-[calc(var(--cell)_+_0.1)] group-data-shown/private:opacity-0 motion-reduce:transition-none"
        />
      ))}
    </svg>
  )
}

interface RevealProps {
  showLabel: string
  hideLabel: string
  className?: string
  testId?: string
}

// 隐私文字：默认马赛克，点击切换；遮住时原文不进 DOM 和提示
export function PrivateText({ value, cover, showLabel, hideLabel, className, testId }: RevealProps & { value: string; cover?: ReactNode }): ReactNode {
  const [shown, setShown] = useState(false)
  return (
    <button
      type="button"
      className={cn('group/private inline-grid min-w-0 cursor-pointer items-center border-0 bg-transparent p-0 text-start align-baseline text-inherit outline-none [font:inherit] focus-visible:rounded-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background', className)}
      data-shown={shown || undefined}
      data-friction-private={shown || undefined}
      data-testid={testId}
      aria-label={shown ? `${hideLabel}: ${value}` : showLabel}
      title={shown ? value : showLabel}
      onClick={(event) => { event.stopPropagation(); setShown((current) => !current) }}
    >
      {/* 原文放在前面，按钮的基线取自文字而不是马赛克 */}
      {shown ? <span className="col-start-1 row-start-1 min-w-0 [overflow-wrap:anywhere] starting:opacity-0 transition-opacity duration-200" data-private-value="">{value}</span> : null}
      <span className="col-start-1 row-start-1 min-w-0 transition-opacity duration-150 group-data-shown/private:opacity-0" data-private-cover="">
        {cover ?? <Mosaic cols={14} rows={2} className="h-[0.9em] w-[6.3em] max-w-full" />}
      </span>
    </button>
  )
}

// 隐私块（如配对二维码）：遮住时内容不渲染，点开后马赛克逐格散开
export function PrivateBlock({ children, size, showLabel, hideLabel, className, testId }: RevealProps & { children: ReactNode; size: number }): ReactNode {
  const [shown, setShown] = useState(false)
  return (
    <button
      type="button"
      className={cn('group/private relative inline-grid shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background', className)}
      style={{ width: size, height: size }}
      data-shown={shown || undefined}
      data-friction-private={shown || undefined}
      data-testid={testId}
      aria-label={shown ? hideLabel : showLabel}
      title={shown ? hideLabel : showLabel}
      onClick={() => setShown((current) => !current)}
    >
      {shown ? <span className="col-start-1 row-start-1 flex text-foreground starting:opacity-0 transition-opacity duration-300">{children}</span> : null}
      <span className="pointer-events-none col-start-1 row-start-1 size-full" aria-hidden="true">
        <Mosaic cols={9} rows={9} className="size-full" />
      </span>
      <Eye size={18} aria-hidden className="pointer-events-none col-start-1 row-start-1 text-foreground/70 transition-opacity group-hover/private:text-foreground group-data-shown/private:opacity-0" />
    </button>
  )
}
