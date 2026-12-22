import type { App, Session } from 'electron'

// Codex and Claude sign-in requests went through Node's fetch before they moved to net.fetch; they keep its User-Agent.
export const NODE_USER_AGENT = 'node'

let electronUserAgent: string | undefined

/** Electron's own User-Agent, for requests that stay on it. Empty before identifyAppRequests, when it is still the default. */
export function electronUserAgentHeader(): Record<string, string> {
  return electronUserAgent ? { 'User-Agent': electronUserAgent } : {}
}

// Electron's default User-Agent looks like a browser, and Anthropic's token endpoint answers it with 429
// rate_limit_error. net.fetch sends the default session's value, so the app names itself there. Windows on that
// session keep the browser value: UI libraries read navigator.userAgent to detect the engine and platform.
export function identifyAppRequests(app: Pick<App, 'getVersion' | 'on'>, session: Pick<Session, 'getUserAgent' | 'setUserAgent'>): void {
  const windowUserAgent = session.getUserAgent()
  electronUserAgent = windowUserAgent
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session === session) contents.setUserAgent(windowUserAgent)
  })
  session.setUserAgent(`Inkstone/${app.getVersion()}`)
}
