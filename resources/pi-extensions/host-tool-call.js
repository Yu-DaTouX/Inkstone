import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { takeHostToolToken } from './host-tool-token.js'

export function hostToolsAvailable(env = process.env) {
  return !!(env.YAN_RUNNER_ID && env.YAN_CLI_URL && env.YAN_CLI_TOKEN && env.YAN_SESSION_ID && env.YAN_PROJECT_ID)
}

export function toolText(text, details = {}, isError = false) {
  return { content: [{ type: 'text', text }], details, ...(isError ? { isError: true } : {}) }
}

export function readResult(path) {
  if (typeof path !== 'string' || !path) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function toolTokenHeader(env) {
  const token = env.YAN_TOOL_TOKEN || takeHostToolToken()
  return typeof token === 'string' && token ? { 'x-yan-tool-token': token } : {}
}

function postQuestion(url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, signal }, (res) => {
      resolve({ json: async () => JSON.parse(Buffer.concat(await res.toArray()).toString('utf8')) })
    })
    req.once('error', reject)
    req.end(body)
  })
}

function callFailure(error, signal) {
  if (error?.name === 'TimeoutError' || (signal?.aborted && signal.reason?.name === 'TimeoutError')) {
    return { ok: false, cancelled: false, timedOut: true, error: 'the Inkstone main process did not respond in time' }
  }
  const cancelled = signal?.aborted === true || error?.name === 'AbortError'
  return { ok: false, cancelled, error: cancelled ? 'cancelled' : String(error?.message ?? error) }
}

/**
 * @typedef {{ ok: boolean, summary?: any, data?: any, secrets?: Record<string, string>, error?: string, code?: string, cancelled?: boolean, timedOut?: boolean }} HostToolOutcome
 */

/** @returns {Promise<HostToolOutcome>} */
export async function callHostTool({ command, params, toolCallId, cwd, signal, env = process.env, fetchImpl = command === 'question.ask' ? postQuestion : fetch }) {
  if (!hostToolsAvailable(env)) return { ok: false, error: 'Inkstone host endpoint is not ready' }
  let response
  try {
    response = await fetchImpl(env.YAN_CLI_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.YAN_CLI_TOKEN}`, ...toolTokenHeader(env) },
      body: JSON.stringify({
        apiVersion: 1,
        command,
        params: { ...params, toolCall: { id: toolCallId, cwd: cwd ?? '', subagent: false } },
        sessionId: env.YAN_SESSION_ID,
        projectId: env.YAN_PROJECT_ID
      }),
      signal
    })
  } catch (error) {
    return callFailure(error, signal)
  }
  let payload
  try {
    payload = await response.json()
  } catch (error) {
    if (signal?.aborted) return callFailure(error, signal)
    return { ok: false, error: 'host returned non-JSON' }
  }
  const data = readResult(payload?.resultFile)
  if (!payload?.ok) return { ok: false, error: String(payload?.error ?? 'host error'), code: payload?.code, data }
  if (data === undefined && typeof payload.resultFile === 'string' && payload.resultFile) {
    return { ok: false, error: `the host finished the command but its result file could not be read (${payload.resultFile}); the operation may already have taken effect, so check its state before repeating it`, code: 'result_unreadable', summary: payload.summary ?? {} }
  }
  return { ok: true, summary: payload.summary ?? {}, data, ...(payload.secrets ? { secrets: payload.secrets } : {}) }
}
