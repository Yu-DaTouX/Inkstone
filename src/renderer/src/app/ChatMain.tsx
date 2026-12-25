import { observeHeight, observeWidth } from '../features/split/split-measure'
import { memo, useCallback, useRef, useState, type JSX } from 'react'
import { SessionView } from '../features/session/SessionView'
import { SessionGoalBanner } from '../features/session/SessionGoalBanner'
import { ComposerV3 } from '../features/composer/ComposerV3'
import { useStore } from '../state/store'
import { QUEUE_LANE_MIN, QueueLaneContext } from '../features/composer/queue-lane'

export const ChatMain = memo(function ChatMain(): JSX.Element {
  const convRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useCallback((element: HTMLDivElement | null) => {
    return observeHeight(element, (height) => {
      const planList = element?.querySelector<HTMLElement>('.plan-card-scroll')?.offsetHeight ?? 0
      convRef.current?.style.setProperty('--composer-h', `${Math.max(0, height - planList)}px`)
    })
  }, [])
  const [lane, setLane] = useState<HTMLElement | null>(null)
  const laneRef = useCallback((element: HTMLDivElement | null) => {
    return observeWidth(element, (width) => setLane(width >= QUEUE_LANE_MIN ? element : null))
  }, [])
  const above = useStore((s) => s.settings?.queuePlacement === 'above')
  return (
    <QueueLaneContext.Provider value={above ? null : lane}>
      <SessionGoalBanner />
      <div className="v3-conv" ref={convRef}><SessionView /></div>
      <div className="v3-composer" ref={composerRef}><ComposerV3 /></div>
      <div className="v3-queue-lane" ref={laneRef} />
    </QueueLaneContext.Provider>
  )
})
