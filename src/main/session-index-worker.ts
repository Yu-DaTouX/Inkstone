import { createSessionIndex, type SessionIndex } from './session-index'

export interface SessionIndexRequest {
  id: string
  sessionsDir: string
  indexFile: string
  query: string | null
  limit: number
}

let index: SessionIndex | null = null

const port = process.parentPort
port.on('message', (event: { data: unknown }) => {
  const request = event.data as SessionIndexRequest | null
  if (!request || typeof request !== 'object' || typeof request.id !== 'string') return
  index ??= createSessionIndex({ sessionsDir: request.sessionsDir, indexFile: request.indexFile })
  const task = request.query === null ? index.refresh() : index.search(request.query, request.limit)
  void task.then(
    (value) => port.postMessage({ id: request.id, value }),
    (error: unknown) => port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  )
})
