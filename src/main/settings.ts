import { pick, setUiLang } from '../shared/ui-lang'
import { cleanSessionSpeeds, savedSpeed } from '../shared/fast-mode'
import { readFile, mkdir, copyFile, rename } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, parse, resolve } from 'node:path'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { isBroadAllowRoot } from './guard-roots'
import { cleanModelChoice, cleanModelFavorites, cleanModelHidden, cleanProviderOrder } from '../shared/model-selection'
import {
  SOUND_VOLUME_MAX,
  SOUND_VOLUME_MIN,
  type AppSettings,
  type ProjectRecord,
  type SoundSettings,
  type UserProfile
} from '../shared/ipc'
import { YAN_DIR } from './paths'
import { clampScale } from './zoom-math'
import { projectIdForCwd } from './project-id'
import { DEFAULT_PERMISSION_MODE, isLegacyPermissionMode, normalizePermissionMode } from '../shared/approval'
import { setThinkingDisplayMode } from '../shared/thinking-display'
import { isTranslateTarget } from '../shared/translate'
import { normalizeAutoCompactTokens } from '../shared/context-limits'
import { normalizeAutoArchiveDays } from '../shared/session-archive'
import { normalizeSuggestionInk } from '../shared/suggestion-ink'
import { normalizeUsageCurrency } from '../shared/currency'
import { migratePopups } from '../shared/attention-policy'
import { FONT_UI_DEFAULT, FONT_UI_MAX, FONT_UI_MIN, sanitizeFontCodePreset, sanitizeFontList, sanitizeFontName, sanitizeFontSize, sanitizeFontUiPreset, sanitizeComposerHeight, sanitizeStreamWidth, sanitizeGlassOpacity, sanitizeSessionBarOpacity, sanitizeWindowGlass, sanitizeWindowGlassOpacity, sanitizeWindowGradient, sanitizeContrast, sanitizePanelMotion, sanitizeDarkStyle } from '../shared/appearance'
import { allowedSiteList } from './preview-site-access'
import { normalizeBrowserZoom, normalizeSearchEngine } from '../shared/browser-navigation'
import { electronGuardSealStore, guardFieldsOf, sameGuardFields, trustedGuardFields, type GuardFields } from './settings-guard-seal'
import { subscriptionSchedule } from '../shared/subscription-schedule'
import { atomicWriteFile } from './atomic-write'

const DIR = YAN_DIR
const FILE = join(DIR, 'desktop.json')

const LANGS = ['zh-CN', 'en-US'] as const
function detectLang(): (typeof LANGS)[number] {
  try {
    const l = (app.getLocale?.() || '').toLowerCase()
    if (l) return l.startsWith('zh') ? 'zh-CN' : 'en-US'
  } catch {
  }
  try {
    const l = (Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase()
    return l.startsWith('zh') ? 'zh-CN' : 'en-US'
  } catch {
    return 'zh-CN'
  }
}

const DEFAULTS: AppSettings = {
  cwd: homedir(),
  theme: 'dark',
  lang: 'zh-CN',
  recentCwds: [],
  projectNames: {},
  projects: [],
  providerBudgets: {},
  rightPanelOpen: true,
  alwaysOnTop: false,
  uiScale: 0,
  profile: defaultProfile(),
  codemode: 'auto',
  guardOutsideWrites: true,
  permissionMode: DEFAULT_PERMISSION_MODE,
  guardAllowRoots: [],
  browserAllowedSites: [],
  checkpointsEnabled: true,
  sendKey: 'auto',
  responseDetail: 'standard',
  density: 'comfortable',
  sound: defaultSound()
}

function defaultSound(): SoundSettings {
  return {
    enabled: true,
    volume: 0.4,
    notifications: true,
    events: { done: true, question: true, error: true },
    popups: { done: true, question: true, error: true }
  }
}

function sanitizeCloseAction(v: unknown): AppSettings['closeAction'] {
  return v === 'tray' || v === 'quit' ? v : undefined
}

function sanitizeSound(v: unknown): SoundSettings {
  const d = defaultSound()
  if (!v || typeof v !== 'object') return d
  const o = v as Partial<SoundSettings> & Record<string, unknown>
  const rawVol = typeof o.volume === 'number' ? o.volume : Number(o.volume)
  const volume = Number.isFinite(rawVol)
    ? Math.min(SOUND_VOLUME_MAX, Math.max(SOUND_VOLUME_MIN, rawVol))
    : d.volume
  const ev = o.events && typeof o.events === 'object' ? (o.events as Record<string, unknown>) : {}
  const events = {
    done: ev.done === undefined ? d.events.done : ev.done === true,
    question: ev.question === undefined ? d.events.question : ev.question === true,
    error: ev.error === undefined ? d.events.error : ev.error === true
  }
  return { enabled: o.enabled === undefined ? d.enabled : o.enabled === true, volume, notifications: o.notifications !== false, events, popups: migratePopups(o.popups, events) }
}

function defaultProfile(): UserProfile {
  return {
    name: ''
  }
}

function sanitizeProfile(v: unknown): UserProfile {
  const d = defaultProfile()
  if (!v || typeof v !== 'object') return d
  const o = v as Partial<UserProfile> & Record<string, unknown>
  return {
    name: typeof o.name === 'string' ? o.name.slice(0, 32) : d.name
  }
}

function projectId(cwd: string, isTaken?: (id: string) => boolean): string {
  return projectIdForCwd(cwd, isTaken)
}

const PROJECT_ICON_COLORS = 8

function sanitizeProjects(v: unknown, names: Record<string, string>, recent: string[], cwd: string): ProjectRecord[] {
  const now = Date.now()
  const raw = Array.isArray(v) ? v : []
  const out: ProjectRecord[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Partial<ProjectRecord>
    if (typeof o.id !== 'string' || !o.id || typeof o.cwd !== 'string' || !o.cwd || seen.has(o.id)) continue
    seen.add(o.id)
    const record: ProjectRecord = { id: o.id.slice(0, 80), cwd: o.cwd, name: typeof o.name === 'string' ? o.name.trim().slice(0, 64) : '', archived: o.archived === true, createdAt: Number.isFinite(o.createdAt) ? Number(o.createdAt) : now, updatedAt: Number.isFinite(o.updatedAt) ? Number(o.updatedAt) : now }
    if (Number.isInteger(o.iconColor) && Number(o.iconColor) >= 1 && Number(o.iconColor) <= PROJECT_ICON_COLORS) record.iconColor = Number(o.iconColor)
    const iconText = typeof o.iconText === 'string' ? [...o.iconText.trim()].slice(0, 2).join('') : ''
    if (iconText) record.iconText = iconText
    if (o.pinned === true) record.pinned = true
    out.push(record)
  }
  const usedIds = new Set(out.map((p) => p.id))
  for (const path of new Set([...Object.keys(names), ...recent, cwd])) {
    // Legacy projects are recovered before the recent list is trimmed to 8.
    if (typeof path !== 'string' || !path.trim() || out.some((p) => p.cwd === path)) continue
    const id = projectId(path, (candidate) => usedIds.has(candidate))
    usedIds.add(id)
    const name = typeof names[path] === 'string' ? names[path].trim().slice(0, 64) : ''
    out.push({ id, cwd: path, name, archived: false, createdAt: now, updatedAt: now })
  }
  return out
}

let cached: AppSettings | null = null
let cacheGeneration = 0

let writeQueue: Promise<unknown> = Promise.resolve()

const guardTamperedNotice = () => pick('检测到权限设置被砚以外的程序改动，已恢复为你在设置里选择的档位。', 'Permission settings were changed by a program other than Inkstone. Restored to the level you chose in settings.')
const guardUnsealedNotice = () => pick('权限设置没有可核对的加密记录（首次升级或记录丢失），已回到「有疑问就问我」并开启项目外写入确认，允许目录已清空；需要时请在设置里重新选择。', 'Permission settings have no verifiable sealed record (first upgrade or record lost). Reverted to "Ask when in doubt" with outside-project write confirmation on and allowed folders cleared. Change them again in settings if needed.')
let guardNoticeSink: ((message: string) => void) | null = null
let pendingGuardNotices: string[] = []
let lastGuardNoticeKey = ''

export function setGuardSettingsNoticeSink(sink: (message: string) => void): void {
  guardNoticeSink = sink
  const messages = pendingGuardNotices
  pendingGuardNotices = []
  for (const message of messages) sink(message)
}

function noticeGuardSettings(message: string, key: string): void {
  if (key === lastGuardNoticeKey) return
  lastGuardNoticeKey = key
  if (guardNoticeSink) guardNoticeSink(message)
  else pendingGuardNotices.push(message)
}

async function enforceGuardSeal(settings: AppSettings, quiet = false): Promise<AppSettings> {
  const store = await electronGuardSealStore()
  if (!store) return settings
  const file = guardFieldsOf(settings)
  const seal = await store.read()
  const trusted = trustedGuardFields(file, seal)
  if (!seal || !sameGuardFields(seal, trusted)) await store.write(trusted).catch(() => undefined)
  if (!sameGuardFields(file, trusted)) {
    if (!quiet) noticeGuardSettings(seal ? guardTamperedNotice() : guardUnsealedNotice(), JSON.stringify(file))
    void patchSettings({}).catch(() => undefined)
  }
  return { ...settings, ...trusted }
}

export async function dangerGuardPrefs(): Promise<{ mode: GuardFields['permissionMode']; outsideWrites: boolean; allowRoots: string[] }> {
  const fields = guardFieldsOf(await getSettings())
  return { mode: fields.permissionMode, outsideWrites: fields.guardOutsideWrites, allowRoots: fields.guardAllowRoots }
}

function invalidate(): void {
  cacheGeneration++
  cached = null
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

async function defaultWorkFolder(): Promise<string> {
  let documents = join(homedir(), 'Documents')
  try {
    documents = app.getPath('documents')
  } catch {
  }
  const dir = join(documents, '砚')
  try {
    await mkdir(dir, { recursive: true })
    return dir
  } catch {
    return homedir()
  }
}

function normalizeCodemode(value: unknown): NonNullable<AppSettings['codemode']> {
  return value === 'auto' || value === 'on' || value === 'off' ? value : 'auto'
}

const RETIRED_SETTINGS_KEYS = new Set<string>(['fastMode', 'railWidth', 'panelWidth', 'browserHeight', 'toolOrder', 'toolHidden', 'toolHeights', 'toolDetail', 'toolDetailV2', 'toolDetailExplicit', 'toolLayout', 'autonomous', 'defaultWorkMode', 'questionFrequency', 'capabilityStrategy', 'memoryOrder', 'projectKnowledge', 'workspaceMode', 'activityModels', 'backgroundCustom', 'backgroundCustomLight', 'liveThinking', 'processLayout', 'temperatureByModel', 'fontSizeBody', 'projectScripts', 'projectGroups', 'projectOrder'])

function sanitizeSettings(parsed: Partial<AppSettings>): AppSettings {
  const { contextTrim: _contextTrim, contextTrimTokens: _contextTrimTokens, codemodeEnabled: _codemodeEnabled, ...remaining } = parsed as Partial<AppSettings> & { contextTrim?: unknown; contextTrimTokens?: unknown; codemodeEnabled?: unknown }
  const current = Object.fromEntries(Object.entries(remaining).filter(([key]) => !/^(desktopPet|comfy)/i.test(key) && !RETIRED_SETTINGS_KEYS.has(key)))
  const settings = { ...DEFAULTS, ...current } as AppSettings
  if (settings.theme !== 'light' && settings.theme !== 'dark') settings.theme = 'dark'
  if (!Array.isArray(settings.recentCwds)) settings.recentCwds = []
  if (!settings.projectNames || typeof settings.projectNames !== 'object' || Array.isArray(settings.projectNames)) settings.projectNames = {}
  settings.projects = sanitizeProjects(settings.projects, settings.projectNames, settings.recentCwds, settings.cwd)
  if (!settings.providerBudgets || typeof settings.providerBudgets !== 'object' || Array.isArray(settings.providerBudgets)) settings.providerBudgets = {}
  if (typeof settings.rightPanelOpen !== 'boolean') settings.rightPanelOpen = true
  settings.alwaysOnTop = settings.alwaysOnTop === true
  settings.uiScale = clampScale(settings.uiScale)
  settings.profile = sanitizeProfile(settings.profile)
  settings.codemode = normalizeCodemode(current.codemode)
  settings.guardOutsideWrites = !isLegacyPermissionMode(settings.permissionMode) && settings.guardOutsideWrites === true
  settings.permissionMode = normalizePermissionMode(settings.permissionMode)
  settings.lastMainModel = cleanModelChoice(settings.lastMainModel)
  for (const key of ['lastSubagentModel', 'subagentDefaultModel', 'subagentModelForce']) delete (settings as unknown as Record<string, unknown>)[key]
  settings.modelFavorites = cleanModelFavorites(settings.modelFavorites)
  settings.modelHidden = cleanModelHidden(settings.modelHidden)
  settings.modelProviderOrder = cleanProviderOrder(settings.modelProviderOrder)
  settings.checkpointsEnabled = settings.checkpointsEnabled !== false
  settings.userAddressEnabled = settings.userAddressEnabled === false ? false : undefined
  settings.guardAllowRoots = cleanAllowRoots(settings.guardAllowRoots)
  settings.browserAllowedSites = allowedSiteList(settings.browserAllowedSites)
  settings.browserSearchEngine = normalizeSearchEngine(settings.browserSearchEngine)
  settings.browserZoom = normalizeBrowserZoom(settings.browserZoom)
  settings.linkOpenTarget = settings.linkOpenTarget === 'external' ? 'external' : undefined
  settings.nativeWebSearch = settings.nativeWebSearch === true ? true : undefined
  settings.defaultSessionSpeed = savedSpeed(settings.defaultSessionSpeed)
  settings.sessionSpeeds = cleanSessionSpeeds(settings.sessionSpeeds)
  settings.compressArchivedSessions = settings.compressArchivedSessions === false ? false : undefined
  settings.magpieSync = settings.magpieSync === true ? true : undefined
  settings.thinkingDisplay = settings.thinkingDisplay === 'updates' ? 'updates' : undefined
  settings.translateService = settings.translateService === 'google' || settings.translateService === 'model' ? settings.translateService : undefined
  settings.translateTarget = settings.translateTarget !== 'auto' && isTranslateTarget(settings.translateTarget) ? settings.translateTarget : undefined
  settings.translateModel = typeof settings.translateModel === 'string' && /^[^/\s]+\/\S+$/.test(settings.translateModel) && settings.translateModel.length <= 200 ? settings.translateModel : undefined
  settings.subagentNotify = settings.subagentNotify === false ? false : undefined
  settings.streamLoopAutoContinue = settings.streamLoopAutoContinue === false ? false : undefined
  if (settings.subscriptionSchedule !== undefined) settings.subscriptionSchedule = subscriptionSchedule(settings.subscriptionSchedule)
  settings.quotaAutoResume = settings.quotaAutoResume === true ? true : undefined
  settings.apiKeyFailover = settings.apiKeyFailover === true ? true : undefined
  settings.accountFailover = settings.accountFailover === true ? true : undefined
  settings.subagentHistoryPrune = settings.subagentHistoryPrune === false ? false : undefined
  settings.workspaceTiles = settings.workspaceTiles === false ? false : undefined
  settings.streamPlanCard = settings.streamPlanCard === false ? false : undefined
  settings.smoothText = settings.smoothText === true ? true : undefined
  settings.frictionRecorder = settings.frictionRecorder === true ? true : undefined
  settings.telemetry = settings.telemetry === false ? false : undefined
  settings.usageCurrency = normalizeUsageCurrency(settings.usageCurrency)
  settings.sendKey =
    settings.sendKey === 'enter' || settings.sendKey === 'ctrlEnter' ? settings.sendKey : 'auto'
  settings.queuePlacement = settings.queuePlacement === 'above' ? 'above' : undefined
  settings.responseDetail =
    settings.responseDetail === 'brief' || settings.responseDetail === 'detailed'
      ? settings.responseDetail
      : 'standard'
  settings.density =
    settings.density === 'compact' || settings.density === 'comfortable'
      ? settings.density
      : 'standard'
  settings.sound = sanitizeSound(settings.sound)
  settings.remoteAccess = sanitizeRemoteAccess(settings.remoteAccess)
  settings.keepAwakeWhileWorking = settings.keepAwakeWhileWorking === false ? false : undefined
  settings.keepAwakeOnBattery = settings.keepAwakeOnBattery === false ? false : undefined
  settings.closeAction = sanitizeCloseAction(settings.closeAction)
  settings.visualAnswers = settings.visualAnswers === false ? false : undefined
  const legacyWrapUpOff = (settings as { wrapUpCard?: unknown }).wrapUpCard === false
  settings.promptSuggestions = settings.promptSuggestions === false || (settings.promptSuggestions === undefined && legacyWrapUpOff) ? false : undefined
  settings.promptSuggestionsLocal = settings.promptSuggestionsLocal === true ? true : undefined
  settings.suggestionInk = normalizeSuggestionInk(settings.suggestionInk)
  delete (settings as { wrapUpCard?: unknown }).wrapUpCard
  settings.asciiBackground = settings.asciiBackground === false ? false : undefined
  settings.autoCompactTokens = normalizeAutoCompactTokens(settings.autoCompactTokens)
  settings.fontUi = sanitizeFontUiPreset(settings.fontUi)
  settings.fontUiCustom = sanitizeFontList(settings.fontUiCustom)
  settings.fontCode = sanitizeFontCodePreset(settings.fontCode)
  settings.fontCodeCustom = sanitizeFontName(settings.fontCodeCustom)
  settings.fontSizeUi = sanitizeFontSize(settings.fontSizeUi, FONT_UI_MIN, FONT_UI_MAX, FONT_UI_DEFAULT)
  settings.streamWidth = sanitizeStreamWidth(settings.streamWidth)
  settings.composerHeight = sanitizeComposerHeight(settings.composerHeight)
  settings.reduceMotion = settings.reduceMotion === true ? true : undefined
  settings.scrollbars = settings.scrollbars === 'always' ? 'always' : undefined
  settings.glassOpacity = sanitizeGlassOpacity(settings.glassOpacity)
  settings.sessionBarOpacity = sanitizeSessionBarOpacity(settings.sessionBarOpacity)
  settings.windowGlass = sanitizeWindowGlass(settings.windowGlass)
  settings.windowGlassOpacity = sanitizeWindowGlassOpacity(settings.windowGlassOpacity)
  settings.windowGradient = sanitizeWindowGradient(settings.windowGradient)
  settings.contrast = sanitizeContrast(settings.contrast)
  settings.codeWrap = settings.codeWrap === false ? false : undefined
  settings.panelMotionMs = sanitizePanelMotion(settings.panelMotionMs)
  settings.sidebarLayout = settings.sidebarLayout === 'flat' ? 'flat' : undefined
  settings.cloneDir = cleanCloneDir(settings.cloneDir)
  delete (settings as { peerGithubLogins?: unknown }).peerGithubLogins
  settings.autoArchiveDays = typeof settings.autoArchiveDays === 'number' ? normalizeAutoArchiveDays(settings.autoArchiveDays) : undefined
  settings.voiceInput = sanitizeVoiceInput(settings.voiceInput)
  settings.theme = settings.theme === 'light' ? 'light' : 'dark'
  settings.darkStyle = sanitizeDarkStyle(settings.darkStyle)
  settings.themeFollowSystem = settings.themeFollowSystem === true ? true : undefined
  settings.timeFormat = settings.timeFormat === 'h12' || settings.timeFormat === 'h23' ? settings.timeFormat : undefined
  settings.renderMath = settings.renderMath === false ? false : undefined
  settings.diffIgnoreWhitespace = settings.diffIgnoreWhitespace === true ? true : undefined
  settings.titleInstructions = cleanTitleInstructions(settings.titleInstructions)
  settings.lang = LANGS.includes(parsed.lang as (typeof LANGS)[number]) ? parsed.lang! : detectLang()
  settings.recentCwds = settings.recentCwds.filter((cwd): cwd is string => typeof cwd === 'string' && !!cwd.trim()).filter((cwd, index, all) => all.indexOf(cwd) === index).slice(0, 8)
  settings.projectNames = Object.fromEntries(Object.entries(settings.projectNames)
    .filter(([path, name]) => path && typeof name === 'string' && !!name.trim())
    .map(([path, name]) => [path, name.trim().slice(0, 64)]))
  settings.providerBudgets = Object.fromEntries(Object.entries(settings.providerBudgets)
    .filter(([provider, budget]) => provider && typeof budget === 'number' && Number.isFinite(budget) && budget >= 0))
  return settings
}

let loading: Promise<AppSettings> | null = null

export async function getSettings(): Promise<AppSettings> {
  if (cached) return structuredClone(cached)
  if (!loading) {
    const task = loadSettings().finally(() => {
      if (loading === task) loading = null
    })
    loading = task
  }
  return structuredClone(await loading)
}

async function loadSettings(): Promise<AppSettings> {
  const generation = cacheGeneration
  let parsed: Partial<AppSettings>
  let text: string | undefined
  try {
    text = await readFile(FILE, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(pick(`设置读取失败：${error instanceof Error ? error.message : String(error)}`, `Failed to read settings: ${error instanceof Error ? error.message : String(error)}`))
    }
  }
  let healedBackup: string | null = null
  if (text === undefined) parsed = {}
  else {
    try {
      const value: unknown = JSON.parse(text)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(pick('设置文件必须是对象', 'The settings file must be an object'))
      parsed = value as Partial<AppSettings>
    } catch (error) {
      const backup = `${FILE}.corrupt-${randomUUID()}.bak`
      try {
        await rename(FILE, backup)
      } catch {
        try {
          await copyFile(FILE, backup)
        } catch {
          throw new Error(pick(`设置解析失败，且无法备份原文件，已拒绝覆盖：${error instanceof Error ? error.message : String(error)}`, `Failed to parse settings and could not back up the original. Refusing to overwrite: ${error instanceof Error ? error.message : String(error)}`))
        }
      }
      parsed = {}
      healedBackup = backup
    }
  }
  if (typeof parsed.cwd !== 'string' || !parsed.cwd.trim() || !isAbsolute(parsed.cwd) || !isDirectory(parsed.cwd)) parsed.cwd = await defaultWorkFolder()
  const sanitized = sanitizeSettings(parsed)
  setUiLang(sanitized.lang)
  const loaded = await enforceGuardSeal(sanitized, healedBackup !== null)
  if (healedBackup) noticeGuardSettings(pick(`设置文件损坏，已备份为 ${basename(healedBackup)}，这次用默认设置启动（权限档按加密记录恢复）。`, `The settings file is corrupt. Backed up as ${basename(healedBackup)}. Started with defaults (permission level restored from the sealed record).`), `heal:${healedBackup}`)
  if (generation !== cacheGeneration) return cached ?? loadSettings()
  cached = loaded
  setUiLang(loaded.lang)
  setThinkingDisplayMode(loaded.thinkingDisplay)
  return loaded
}

function sanitizeRemoteAccess(value: unknown): AppSettings['remoteAccess'] {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const port = Number(raw.port)
  const bind = typeof raw.bind === 'string' ? raw.bind.trim() : 'loopback'
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
  const directUrlRaw = typeof raw.directUrl === 'string' ? raw.directUrl.trim().replace(/\/+$/, '').slice(0, 300) : ''
  const directUrlValid = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/.test(directUrlRaw)
  return {
    enabled: raw.enabled === true,
    bind: bind === 'tailscale' || bind === 'radmin' || bind === 'loopback' || (ipv4.test(bind) && bind !== '0.0.0.0') ? bind : 'loopback',
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 37892,
    ...(directUrlValid ? { directUrl: directUrlRaw } : {}),
    ...(sanitizeRelay(raw.relay) ? { relay: sanitizeRelay(raw.relay) } : {})
  }
}

function sanitizeRelay(value: unknown): NonNullable<AppSettings['remoteAccess']>['relay'] {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const url = typeof raw.url === 'string' ? raw.url.trim().slice(0, 300) : ''
  const valid = /^(https?|wss?):\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/.test(url)
  const webUrlRaw = typeof raw.webUrl === 'string' ? raw.webUrl.trim().replace(/\/+$/, '').slice(0, 300) : ''
  const webUrlValid = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/.test(webUrlRaw)
  return { enabled: raw.enabled === true && valid, url: valid ? url : '', ...(webUrlValid ? { webUrl: webUrlRaw } : {}) }
}

function sanitizeVoiceInput(value: unknown): AppSettings['voiceInput'] {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const model = raw.model as { kind?: unknown; id?: unknown; path?: unknown } | undefined
  const isAbs = (p: unknown): p is string => typeof p === 'string' && /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(p)
  const out: NonNullable<AppSettings['voiceInput']> = {}
  if (model?.kind === 'catalog' && typeof model.id === 'string' && /^[\w.-]{1,64}$/.test(model.id)) out.model = { kind: 'catalog', id: model.id }
  else if (model?.kind === 'file' && isAbs(model.path) && /\.bin$/i.test(model.path)) out.model = { kind: 'file', path: model.path }
  if (isAbs(raw.binaryPath) && /\.exe$/i.test(raw.binaryPath)) out.binaryPath = raw.binaryPath
  if (raw.language === 'auto' || raw.language === 'zh' || raw.language === 'en') out.language = raw.language
  return Object.keys(out).length ? out : undefined
}

export const TITLE_INSTRUCTIONS_MAX = 300

function cleanTitleInstructions(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()
  return text ? Array.from(text).slice(0, TITLE_INSTRUCTIONS_MAX).join('') : undefined
}

function cleanCloneDir(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text && text.length <= 1024 && !text.includes('\0') && isAbsolute(text) ? text : undefined
}

function cleanAllowRoots(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const roots: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string' || !isAbsolute(raw)) continue
    const candidate = resolve(raw)
    const volumeRoot = parse(candidate).root
    const systemRoots = new Set([`${volumeRoot}Windows`.toLowerCase(), '/system', '/usr', '/etc'])
    if (candidate === volumeRoot || systemRoots.has(candidate.toLowerCase()) || isBroadAllowRoot(candidate)) continue
    try { if (statSync(candidate).isDirectory()) roots.push(candidate) } catch { }
  }
  return [...new Set(roots)].slice(0, 30)
}

const RENDERER_SETTINGS_KEYS = new Set<string>(['apiKeyFailover','accountFailover','lastMainModel','modelFavorites','modelHidden','modelProviderOrder','cwd','theme','themeFollowSystem','darkStyle','timeFormat','renderMath','diffIgnoreWhitespace','titleInstructions','lang','recentCwds','projectNames','projects','providerBudgets','rightPanelOpen','alwaysOnTop','closeAction','uiScale','profile','codemode','asciiBackground','guardOutsideWrites','permissionMode','checkpointsEnabled','userAddressEnabled','sendKey','queuePlacement','responseDetail','density','sound','subagentNotify','streamLoopAutoContinue','quotaAutoResume','subscriptionSchedule','subagentHistoryPrune','promptSuggestions','promptSuggestionsLocal','suggestionInk','workspaceTiles','streamPlanCard','smoothText','frictionRecorder','telemetry','usageCurrency','remoteAccess','keepAwakeWhileWorking','keepAwakeOnBattery','visualAnswers','autoCompactTokens','fontUi','fontUiCustom','fontCode','fontCodeCustom','fontSizeUi','streamWidth','composerHeight','reduceMotion','scrollbars','glassOpacity','sessionBarOpacity','windowGlass','windowGlassOpacity','windowGradient','contrast','codeWrap','panelMotionMs','sidebarLayout','cloneDir','autoArchiveDays','voiceInput','shortcutOverrides','browserSearchEngine','browserZoom','linkOpenTarget','nativeWebSearch','defaultSessionSpeed','sessionSpeeds','compressArchivedSessions','thinkingDisplay','translateService','translateTarget','translateModel'])
export function validateRendererSettingsPatch(value: unknown): Partial<AppSettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(pick('设置补丁必须是对象', 'The settings patch must be an object'))
  for (const key of Object.keys(value)) if (!RENDERER_SETTINGS_KEYS.has(key) || ['__proto__','constructor','prototype'].includes(key)) throw new Error(pick(`不允许修改设置项：${key}`, `Changing this setting is not allowed: ${key}`))
  return value as Partial<AppSettings>
}

export async function updateSettings(fn: (current: AppSettings) => Partial<AppSettings>): Promise<AppSettings> {
  const task = writeQueue.then(async () => applyPatch(fn(await getSettings())), async () => applyPatch(fn(await getSettings())))
  writeQueue = task.catch(() => undefined)
  return task
}

export async function patchSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const task = writeQueue.then(() => applyPatch(patch), () => applyPatch(patch))
  writeQueue = task.catch(() => undefined)
  return task
}

async function applyPatch(patch: Partial<AppSettings>): Promise<AppSettings> {
  invalidate()
  const cur = await getSettings()
  let next: AppSettings = { ...cur, ...patch }
  if (typeof next.cwd !== 'string' || !next.cwd.trim() || !isAbsolute(next.cwd)) next.cwd = cur.cwd
  next.codemode = normalizeCodemode(next.codemode)
  next.guardOutsideWrites = next.guardOutsideWrites === true
  next.permissionMode = normalizePermissionMode(next.permissionMode)
  next.lastMainModel = cleanModelChoice(next.lastMainModel)
  next.modelFavorites = cleanModelFavorites(next.modelFavorites)
  next.modelHidden = cleanModelHidden(next.modelHidden)
  next.modelProviderOrder = cleanProviderOrder(next.modelProviderOrder)
  next.checkpointsEnabled = next.checkpointsEnabled !== false
  next.userAddressEnabled = next.userAddressEnabled === false ? false : undefined
  next.guardAllowRoots = cleanAllowRoots(next.guardAllowRoots)
  next.browserAllowedSites = allowedSiteList(next.browserAllowedSites)
  next.browserSearchEngine = normalizeSearchEngine(next.browserSearchEngine)
  next.browserZoom = normalizeBrowserZoom(next.browserZoom)
  next.linkOpenTarget = next.linkOpenTarget === 'external' ? 'external' : undefined
  next.nativeWebSearch = next.nativeWebSearch === true ? true : undefined
  next.defaultSessionSpeed = savedSpeed(next.defaultSessionSpeed)
  next.sessionSpeeds = cleanSessionSpeeds(next.sessionSpeeds)
  next.quotaAutoResume = next.quotaAutoResume === true ? true : undefined
  next.compressArchivedSessions = next.compressArchivedSessions === false ? false : undefined
  next.magpieSync = next.magpieSync === true ? true : undefined
  next.thinkingDisplay = next.thinkingDisplay === 'updates' ? 'updates' : undefined
  next.translateService = next.translateService === 'google' || next.translateService === 'model' ? next.translateService : undefined
  next.translateTarget = next.translateTarget !== 'auto' && isTranslateTarget(next.translateTarget) ? next.translateTarget : undefined
  next.translateModel = typeof next.translateModel === 'string' && /^[^/\s]+\/\S+$/.test(next.translateModel) && next.translateModel.length <= 200 ? next.translateModel : undefined
  next.usageCurrency = normalizeUsageCurrency(next.usageCurrency)
  next.sidebarLayout = next.sidebarLayout === 'flat' ? 'flat' : undefined
  next.cloneDir = cleanCloneDir(next.cloneDir)

  if (Array.isArray(patch.recentCwds)) {
    next.recentCwds = [...new Set(patch.recentCwds.filter((path): path is string => typeof path === 'string' && isAbsolute(path)))].slice(0, 8)
  }
  if (patch.projectNames) {
    next.projectNames = Object.fromEntries(Object.entries(patch.projectNames)
      .filter(([path, name]) => path && typeof name === 'string' && name.trim())
      .map(([path, name]) => [path, name.trim().slice(0, 64)]))
  }
  if ('projects' in patch) next.projects = sanitizeProjects(patch.projects, next.projectNames, next.recentCwds, next.cwd)
  else next.projects = sanitizeProjects(next.projects, next.projectNames, next.recentCwds, next.cwd)
  next.profile = sanitizeProfile({ ...next.profile, ...(patch.profile ?? {}) })
  if ('sound' in patch) {
    const base = cur.sound
    const incoming = (patch.sound ?? {}) as Partial<SoundSettings>
    next.sound = sanitizeSound({
      ...base,
      ...incoming,
      events: { ...base.events, ...(incoming.events ?? {}) },
      popups: { ...base.popups, ...(incoming.popups ?? {}) }
    })
  }
  if (next.cwd && next.cwd !== cur.cwd) {
    next.recentCwds = [next.cwd, ...next.recentCwds.filter((p) => p !== next.cwd)].slice(0, 8)
  }
  if ('remoteAccess' in patch) next.remoteAccess = sanitizeRemoteAccess(next.remoteAccess)
  if ('keepAwakeWhileWorking' in patch) next.keepAwakeWhileWorking = next.keepAwakeWhileWorking === false ? false : undefined
  if ('keepAwakeOnBattery' in patch) next.keepAwakeOnBattery = next.keepAwakeOnBattery === false ? false : undefined
  if ('closeAction' in patch) next.closeAction = sanitizeCloseAction(next.closeAction)
  if ('visualAnswers' in patch) next.visualAnswers = next.visualAnswers === false ? false : undefined
  if ('promptSuggestions' in patch) next.promptSuggestions = next.promptSuggestions === false ? false : undefined
  if ('suggestionInk' in patch) next.suggestionInk = normalizeSuggestionInk(next.suggestionInk)
  if ('promptSuggestionsLocal' in patch) next.promptSuggestionsLocal = next.promptSuggestionsLocal === true ? true : undefined
  if ('autoCompactTokens' in patch) next.autoCompactTokens = normalizeAutoCompactTokens(next.autoCompactTokens)
  if ('fontUi' in patch) next.fontUi = sanitizeFontUiPreset(next.fontUi)
  if ('fontUiCustom' in patch) next.fontUiCustom = sanitizeFontList(next.fontUiCustom)
  if ('fontCode' in patch) next.fontCode = sanitizeFontCodePreset(next.fontCode)
  if ('fontCodeCustom' in patch) next.fontCodeCustom = sanitizeFontName(next.fontCodeCustom)
  if ('fontSizeUi' in patch) next.fontSizeUi = sanitizeFontSize(next.fontSizeUi, FONT_UI_MIN, FONT_UI_MAX, FONT_UI_DEFAULT)
  if ('autoArchiveDays' in patch) next.autoArchiveDays = typeof next.autoArchiveDays === 'number' ? normalizeAutoArchiveDays(next.autoArchiveDays) : undefined
  if ('voiceInput' in patch) next.voiceInput = sanitizeVoiceInput(next.voiceInput)
  next.projects = sanitizeProjects(next.projects, next.projectNames, next.recentCwds, next.cwd).map((project) => ({
    ...project,
    name: next.projectNames[project.cwd] ?? project.name
  }))

  next = sanitizeSettings(next)
  const sealStore = await electronGuardSealStore()
  const guardChanged = !sameGuardFields(guardFieldsOf(cur), guardFieldsOf(next))
  let sealWritten = false
  try {
    if (sealStore && guardChanged) {
      await sealStore.write(guardFieldsOf(next))
      sealWritten = true
    }
    await atomicWriteFile(FILE, JSON.stringify(next, null, 2), { syncDir: true, durable: true })
  } catch (e) {
    if (sealStore && sealWritten) await sealStore.write(guardFieldsOf(cur)).catch(() => undefined)
    invalidate()
    throw new Error(pick(`设置写入失败：${e instanceof Error ? e.message : String(e)}`, `Failed to write settings: ${e instanceof Error ? e.message : String(e)}`))
  }
  cacheGeneration++
  cached = next
  setUiLang(next.lang)
  setThinkingDisplayMode(next.thinkingDisplay)
  return structuredClone(next)
}
