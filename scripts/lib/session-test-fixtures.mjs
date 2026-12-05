import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleTest } from './test-bundle.mjs'

export const RENDERER_DEFINES = {
  'import.meta.env.DEV': 'false',
  'import.meta.env.PROD': 'true',
  requestAnimationFrame: 'globalThis.requestAnimationFrame',
  cancelAnimationFrame: 'globalThis.cancelAnimationFrame'
}

export function installStoreGlobals({ documentElement = { lang: 'zh-CN' } } = {}) {
  const keys = ['window', 'document', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'navigator']
  const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  const storage = new Map()
  globalThis.localStorage = {
    getItem: key => storage.get(String(key)) ?? null,
    setItem: (key, value) => storage.set(String(key), String(value)),
    removeItem: key => storage.delete(String(key)),
    clear: () => storage.clear(),
    key: () => null,
    length: 0
  }
  globalThis.requestAnimationFrame = (fn) => {
    fn(0)
    return 0
  }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
    hasFocus: () => true,
    ...(documentElement ? { documentElement } : {}),
    querySelector: () => null,
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} })
  }
  if (!('navigator' in globalThis)) globalThis.navigator = { userAgent: 'node' }

  return () => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

export function storeWindow(yan = new Proxy({}, { get: () => async () => undefined })) {
  return { yan, addEventListener() {}, removeEventListener() {}, location: { href: 'http://localhost/' } }
}

export function rendererStoreBundle(directory, defaultDefine = RENDERER_DEFINES) {
  return async (entry, name, define = defaultDefine) => {
    const outfile = join(directory, name)
    await bundleTest({ entryPoints: [entry], outfile, platform: 'neutral', logLevel: 'silent', define })
    return import(pathToFileURL(outfile).href)
  }
}

export function sessionStatePayload(sessionId, running, file) {
  return {
    sessionId,
    sessionFile: file,
    cwd: 'C:/proj',
    isAgentRunning: running,
    isStreaming: running,
    isCompacting: false,
    availableThinkingLevels: []
  }
}

export function sessionStoreState(sessions, queue, overrides) {
  return {
    sessions,
    settings: { cwd: 'C:/proj', projects: [] },
    session: null,
    messages: [],
    activeRunnerId: null,
    runners: [],
    sessionRuntimes: {},
    peekedPath: null,
    peekedSessionId: null,
    peekNote: null,
    pendingActivation: null,
    queue,
    todos: [],
    todoHistory: [],
    uiRequests: [],
    statuses: {},
    widgets: {},
    widgetPlacements: {},
    goal: null,
    handoff: null,
    stats: null,
    notices: [],
    ...overrides
  }
}

export function sessionSnapshot(sessionId, {
  runId = `run-${sessionId}`, generation = 1, session = null, messages = [],
  queue = { steering: [], followUp: [] }, draft = '', draftAttachments
} = {}) {
  return {
    runtime: { sessionId, runId, generation },
    session,
    messages,
    stats: null,
    queue,
    todos: [],
    todoHistory: [],
    uiRequests: [],
    statuses: {},
    widgets: {},
    widgetPlacements: {},
    draft,
    ...(draftAttachments === undefined ? {} : { draftAttachments }),
    goal: null,
    models: [],
    thinkingLevels: [],
    commands: [],
    touchedAt: 1
  }
}

export function sessionImage(id) {
  return {
    id,
    kind: 'image',
    name: `${id}.png`,
    mimeType: 'image/png',
    size: 4,
    data: 'AAAA',
    preview: 'data:image/png;base64,AAAA'
  }
}
