import { lazy, Suspense, useCallback, useEffect, useState, type ReactElement } from 'react'
import { useRecapInvite } from '../recap/recap-invite'
import { WhatsNewDialog } from './WhatsNewDialog'
import { watchUpdateHold } from './update-hold'

const RecapInvite = lazy(() => import('../recap/RecapInvite').then((m) => ({ default: m.RecapInvite })))

function YearCard(): ReactElement | null {
  const { data, seen, close } = useRecapInvite()
  return data ? <Suspense fallback={null}><RecapInvite data={data} onSeen={seen} onClose={close} /></Suspense> : null
}

// 更新后先看更新说明，看完（或没有说明）再送年度贺卡
export function AfterUpdate({ suppressed }: { suppressed: boolean }): ReactElement {
  const [read, setRead] = useState(false)
  const done = useCallback(() => setRead(true), [])
  useEffect(watchUpdateHold, [])
  return (
    <>
      <WhatsNewDialog onDone={done} />
      {read && !suppressed ? <YearCard /> : null}
    </>
  )
}
