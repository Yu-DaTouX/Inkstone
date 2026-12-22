import type { YearLetterRequest, YearLetterResult } from '../shared/year-recap'
import { pick } from '../shared/ui-lang'
import { callModel, ModelCallError } from './model-call'
import { appModelRuntime } from './plugin-completion'

const TIMEOUT_MS = 180_000
const MAX_PROMPT_CHARS = 8000
const MAX_OUTPUT_CHARS = 20_000

let running: AbortController | null = null

export function cancelYearLetter(): void {
  running?.abort()
}

export async function writeYearLetter(request: YearLetterRequest, call: typeof callModel = callModel): Promise<YearLetterResult> {
  const model = typeof request?.model === 'string' ? request.model : ''
  const prompt = typeof request?.prompt === 'string' ? request.prompt.slice(0, MAX_PROMPT_CHARS) : ''
  cancelYearLetter()
  const controller = new AbortController()
  running = controller
  try {
    const result = await call(
      {
        model,
        prompt,
        system: pick('只输出寄语正文：纯文字，不要标题、列表、Markdown、引号或解释。', 'Output only the letter itself: plain text, no title, lists, Markdown, quotes or commentary.'),
        timeoutMs: TIMEOUT_MS,
        maxOutputChars: MAX_OUTPUT_CHARS,
        signal: controller.signal
      },
      await appModelRuntime()
    )
    return { ok: true, text: result.text, model: result.model }
  } catch (error) {
    return { ok: false, ...(error instanceof ModelCallError && error.kind === 'cancelled' ? { cancelled: true } : {}), error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (running === controller) running = null
  }
}
