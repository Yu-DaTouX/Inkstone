import { readUsageStats } from './usage-stats'
import { syncMagpieUsage } from './magpie-usage'
import type { UsageRange } from '../shared/usage-stats'

interface Request {
  id: string
  range: UsageRange
  magpie?: { roots: string[]; out: string }
}

const port = process.parentPort
port.on('message', (event: { data: unknown }) => {
  const request = event.data as Request | null
  if (!request || typeof request !== 'object' || typeof request.id !== 'string') return
  const task = request.magpie ? syncMagpieUsage(request.magpie.roots, request.magpie.out) : readUsageStats(request.range)
  void task.then(
    (value) => port.postMessage({ id: request.id, value }),
    (error: unknown) => port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  )
})
