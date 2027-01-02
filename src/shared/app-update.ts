import { pick } from './ui-lang'

export const STARTUP_INSTALL_WINDOW_MS = 2 * 60 * 1000

export function compareAppVersions(a: string, b: string): number {
  const split = (raw: string): { core: number[]; pre: string[] } => {
    const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0] ?? ''
    const dash = cleaned.indexOf('-')
    const coreText = dash >= 0 ? cleaned.slice(0, dash) : cleaned
    const preText = dash >= 0 ? cleaned.slice(dash + 1) : ''
    const core = coreText.split('.').map((part) => {
      const n = Number.parseInt(part, 10)
      return Number.isFinite(n) && n >= 0 ? n : 0
    })
    const pre = preText ? preText.split('.').filter(Boolean) : []
    return { core, pre }
  }
  const left = split(a)
  const right = split(b)
  const maxCore = Math.max(left.core.length, right.core.length)
  for (let i = 0; i < maxCore; i++) {
    const lv = left.core[i] ?? 0
    const rv = right.core[i] ?? 0
    if (lv !== rv) return lv > rv ? 1 : -1
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  const maxPre = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < maxPre; i++) {
    const lp = left.pre[i]
    const rp = right.pre[i]
    if (lp === undefined) return -1
    if (rp === undefined) return 1
    if (lp === rp) continue
    const lNum = /^\d+$/.test(lp)
    const rNum = /^\d+$/.test(rp)
    if (lNum && rNum) {
      const ln = Number(lp)
      const rn = Number(rp)
      if (ln !== rn) return ln > rn ? 1 : -1
      continue
    }
    if (lNum !== rNum) return lNum ? -1 : 1
    return lp > rp ? 1 : -1
  }
  return 0
}

export function normalizeInstallExe(exe?: string): string | undefined {
  if (typeof exe !== 'string') return undefined
  const trimmed = exe.trim()
  if (!trimmed) return undefined
  return trimmed.replace(/[\\/]+/g, '/').toLowerCase()
}

export interface StartupInstallProbe {
  pending?: string
  downloaded?: string
  current: string
  automatic: boolean
  approved: boolean
  busy: boolean
  sinceLaunchMs: number
  // 从第一次有更新待装算起，等空闲等了多久
  waitedMs: number
}

// 刚打开就重启最打扰人，只在一直等不到空闲时才用
export const STARTUP_INSTALL_AFTER_MS = 3 * 24 * 60 * 60 * 1000

export function startupInstallDue(probe: StartupInstallProbe): boolean {
  return !!probe.pending && probe.pending === probe.downloaded && probe.pending !== probe.current && probe.automatic && probe.approved && !probe.busy &&
    probe.sinceLaunchMs <= STARTUP_INSTALL_WINDOW_MS && probe.waitedMs >= STARTUP_INSTALL_AFTER_MS
}

export const IDLE_HIDDEN_MS = 5 * 60 * 1000
export const IDLE_AWAY_SECONDS = 10 * 60

export interface IdleInstallProbe {
  // 所有窗口都收起来多久了；还有窗口开着时是 null
  hiddenMs: number | null
  // 键盘鼠标多久没动
  awaySeconds: number
  // 有任务、排队、审批、终端、手机连接等，重启会打断
  working: boolean
}

export function idleInstallReady(probe: IdleInstallProbe): boolean {
  if (probe.working) return false
  return (probe.hiddenMs !== null && probe.hiddenMs >= IDLE_HIDDEN_MS) || probe.awaySeconds >= IDLE_AWAY_SECONDS
}

export const MAX_INSTALL_RESTARTS = 2

export interface InstallRestartRecord {
  version: string
  from: string
  count: number
  exe?: string
  notified?: boolean
  // 用户自己点的安装：没装上要马上告诉他，自动安装的先不打扰
  manual?: boolean
}

// 安装器装不上新版、把旧版重新打开时带上的原因，由 build/fast-update.nsh 的 yanKeepOld 传来
export type UpdateKeptReason = 'space' | 'busy' | 'unpack'

export function updateKeptReason(argv: readonly string[]): UpdateKeptReason | undefined {
  const value = argv.find((arg) => arg.startsWith('--update-kept='))?.slice('--update-kept='.length)
  return value === 'space' || value === 'busy' || value === 'unpack' ? value : undefined
}

export function updateKeptText(reason: UpdateKeptReason): string {
  if (reason === 'space') return pick('磁盘空间不够。请在系统盘和装砚的磁盘各腾出约 700 MB 再试。', 'There is not enough free disk space. Free up about 700 MB on the system drive and on the drive Inkstone is installed on, then try again.')
  if (reason === 'busy') return pick('有别的程序正占用砚安装目录里的文件，比如停在里面的终端，或正在扫描的安全软件。关掉后再试；找不到是谁占用时，重启电脑再试。', 'Another program is using files in the Inkstone install folder, such as a terminal opened there or a security scan. Close it and try again. If you cannot find it, restart the computer first.')
  return pick('新版文件没能完整解压，可能是磁盘满了，或被安全软件拦住。', 'The new version could not be unpacked completely. The disk may be full, or security software may have blocked it.')
}

// The installer may land in a different directory than the exe it relaunches (e.g. two copies installed),
// so a restart that comes back on the same version must not be retried forever.
export function installRestartRecord(record: unknown, pending: string | undefined, current: string, exe?: string): InstallRestartRecord | undefined {
  if (!record || typeof record !== 'object' || !pending) return undefined
  const box = record as Partial<InstallRestartRecord>
  if (box.version !== pending || box.from !== current || typeof box.count !== 'number' || !Number.isFinite(box.count) || box.count < 1) return undefined
  const recordExe = normalizeInstallExe(box.exe)
  const currentExe = normalizeInstallExe(exe)
  if (currentExe && recordExe && recordExe !== currentExe) return undefined
  return {
    version: box.version,
    from: box.from,
    count: Math.floor(box.count),
    ...(recordExe ? { exe: recordExe } : {}),
    ...(box.notified ? { notified: true } : {}),
    ...(box.manual ? { manual: true } : {})
  }
}

export function installRestartsExhausted(record: InstallRestartRecord | undefined): boolean {
  return !!record && record.count >= MAX_INSTALL_RESTARTS
}

export interface AppUpdateWhatsNew {
  version: string
  notes: string
}

export type AppUpdateInstallStage = 'backup' | 'restart'
export type AppUpdateFailedStage = 'check' | 'download' | 'install'

export interface AppUpdateStatus {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'error' | 'manual'
  current: string
  latest?: string
  percent?: number
  error?: string
  failedStage?: AppUpdateFailedStage
  installing?: AppUpdateInstallStage
  // 原始报错；error 是给人看的说法
  errorDetail?: string
  // 签名校验没过的原因：发布页还没有 .sig、对不上、本版本没内置公钥
  signature?: AppUpdateSignatureProblem
  // 便携版和没有更新元数据的发布：直接下载这个文件
  downloadUrl?: string
  // 启动时正在自动安装的版本
  startupInstall?: string
  // 会自动安装：自动更新时等空闲或退出，手动预约时等退出
  scheduled?: boolean
  // 第一次自动安装前要先告诉用户；提醒显示过才会开始自动安装
  introducing?: boolean
  // 手动预约只在本次退出有效，之后打开自动更新也不能扩大授权
  scheduledOnQuit?: boolean
  installStalled?: boolean
  automatic: boolean
  packaged: boolean
  portable?: boolean
  releaseUrl: string
}

export function updateChangedText(): string {
  return pick('更新版本或状态已变化，请在设置 → 关于里重新确认。', 'The update version or status changed. Please confirm again in Settings → About.')
}

export type AppUpdateSignatureProblem = 'missing' | 'mismatch' | 'nokey'

export function signatureProblemKind(problem: string): AppUpdateSignatureProblem {
  if (/no update signing key/i.test(problem)) return 'nokey'
  if (/could not download the signature|has no signature file/i.test(problem)) return 'missing'
  return 'mismatch'
}

export function signatureProblemText(kind: AppUpdateSignatureProblem): string {
  if (kind === 'missing') return pick('这次更新的校验文件还没发布，先不安装，稍后会自动再查。', 'The check file for this update is not published yet. Not installed; it will be checked again later.')
  if (kind === 'nokey') return pick('这个版本没法校验更新包，不能自动安装，请到发布页下载新版。', 'This version cannot verify updates. Download the new version from the releases page.')
  return pick('安装包和发布页的签名对不上，可能被改动过，已删除，没有安装。', 'The installer does not match its signature and may have been altered. It was deleted and not installed.')
}

// 国内访问 GitHub 失败很常见，把常见原始报错说成人话；原文留在 errorDetail
export function friendlyUpdateError(raw: string, stage: AppUpdateFailedStage): string {
  const text = raw || ''
  if (/HTTP (403|429)\b|rate limit/i.test(text)) return pick('GitHub 暂时限制了访问，稍后再试，或直接到发布页下载。', 'GitHub is limiting requests. Try later, or download from the releases page.')
  if (/ERR_CERT|certificate|self[- ]signed/i.test(text)) return pick('连 GitHub 时证书校验失败，检查代理设置或电脑时间。', 'Certificate check failed when reaching GitHub. Check your proxy or system clock.')
  if (/ERR_(CONNECTION|TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK|PROXY|TUNNEL|ADDRESS_UNREACHABLE|EMPTY_RESPONSE)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out|TimeoutError|aborted|fetch failed/i.test(text)) return pick('连不上 GitHub，可能需要代理，或稍后再试。', 'Cannot reach GitHub. You may need a proxy, or try again later.')
  if (/HTTP 5\d\d\b/.test(text)) return pick('GitHub 暂时出错，稍后再试。', 'GitHub returned an error. Try again later.')
  if (/HTTP 404\b/.test(text)) return pick('发布页上暂时找不到这个版本的文件，稍后再试。', 'The release files are not on GitHub yet. Try again later.')
  if (/ENOSPC|no space/i.test(text)) return pick('磁盘空间不够，清理后再下载。', 'Not enough disk space. Free some space and download again.')
  if (/EPERM|EACCES|EBUSY|operation not permitted|access is denied/i.test(text)) return pick('没法写入更新文件，可能被杀毒软件拦截。', 'Could not write the update file. Antivirus software may be blocking it.')
  if (/sha512 checksum mismatch|checksum/i.test(text)) return pick('下载的文件不完整，再下载一次。', 'The download was incomplete. Download it again.')
  if (stage === 'install') return pick('没能启动安装程序，可以到发布页手动下载安装。', 'The installer did not start. You can install manually from the releases page.')
  if (stage === 'download') return pick('下载没有完成，稍后再试。', 'The download did not finish. Try again later.')
  return pick('没能检查更新，稍后再试。', 'Could not check for updates. Try again later.')
}
