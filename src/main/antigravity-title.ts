import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AntigravityImage } from '../shared/antigravity'
import { launchAntigravity } from './antigravity'

export async function requestAntigravityTitle(opts: {
  cwd: string
  modelId: string
  prompt: string
  images?: AntigravityImage[]
  signal: AbortSignal
}): Promise<string | null> {
  const { signal, modelId } = opts
  if (signal.aborted || !modelId) return null
  const workspace = await mkdtemp(join(tmpdir(), 'inkstone-agy-title-'))
  try {
    if (signal.aborted) return null
    const session = launchAntigravity(opts.cwd, workspace)
    const stop = (): void => {
      session.cancel()
      void session.close()
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      let text = ''
      session.onEvent = (event) => {
        if (event.type === 'text') {
          text += event.text
          if (text.length > 4096) stop()
        } else if (event.type === 'permission' || event.type === 'question' || event.type === 'elicitation' || event.type === 'tool') {
          if (event.type === 'elicitation') session.replyElicitation(event.id, { action: 'decline' })
          else if (event.type !== 'tool') session.reply(event.id, null)
          stop()
        }
      }
      const models = await session.start(workspace, undefined, { mode: 'plan' })
      if (models.current !== modelId) await session.selectModel(modelId)
      await session.confirmPromptMode('plan')
      const reason = await session.prompt(opts.prompt, modelId, undefined, 'plan', opts.images)
      return reason === 'end_turn' && !signal.aborted ? text : null
    } finally {
      signal.removeEventListener('abort', stop)
      await session.close()
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}
