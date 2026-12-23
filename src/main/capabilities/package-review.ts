import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pick } from '../../shared/ui-lang'
import { isSkillCode, isSkillProse, reviewSkillFiles, skillSecurityWarnings, skillWarningText, SKILL_SECURITY_MAX_FINDINGS, type SkillSecurityFinding, type SkillSecurityReview } from '../../shared/skill-security'
import { reviewPiPackageSkills } from './pi-package-smoke'
import { formatSkillModelReview, type SkillModelReview } from './skill-model-review'

const OWN_FILE_MAX = 2000
const DEPENDENCY_FILE_MAX = 6000
const DEPENDENCY_BYTES_MAX = 48 * 1024 * 1024
const FILE_BYTES_MAX = 4 * 1024 * 1024
const BATCH_BYTES = 2 * 1024 * 1024

type PackageFile = { path: string; content: Uint8Array }

export interface PackageReviewInput {
  name: string
  description: string
  review: SkillSecurityReview
  warnings: SkillSecurityFinding[]
  files: PackageFile[]
}

async function listFiles(root: string, max: number, enter: (path: string) => boolean): Promise<{ files: { path: string; bytes: number }[]; skipped: number }> {
  const files: { path: string; bytes: number }[] = []
  let skipped = 0
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name === '.git') continue
      const full = join(dir, entry.name)
      const path = relative(root, full).replaceAll('\\', '/')
      if (entry.isDirectory()) {
        if (enter(path)) await visit(full)
        continue
      }
      if (!entry.isFile()) continue
      const bytes = (await lstat(full)).size
      if (files.length < max && bytes <= FILE_BYTES_MAX) files.push({ path, bytes })
      else if (isSkillCode(path) || isSkillProse(path)) skipped++
    }
  }
  await visit(root)
  return { files, skipped }
}

const readPackageFile = async (root: string, path: string): Promise<PackageFile> => ({ path, content: new Uint8Array(await readFile(join(root, path))) })

// 随包依赖默认不给模型看，载荷就可能藏在这里：只查高危结构，分批让出主进程
async function reviewDependencies(root: string): Promise<{ findings: SkillSecurityFinding[]; files: PackageFile[]; skipped: number }> {
  const { files, skipped } = await listFiles(root, DEPENDENCY_FILE_MAX, (path) => path.split('/')[0] === 'node_modules')
  const listed = files.filter((file) => file.path.startsWith('node_modules/'))
  const findings: SkillSecurityFinding[] = []
  const flagged: PackageFile[] = []
  let total = 0
  let next = 0
  while (next < listed.length && total < DEPENDENCY_BYTES_MAX) {
    const batch: PackageFile[] = []
    for (let bytes = 0; next < listed.length && bytes < BATCH_BYTES; next++) {
      bytes += listed[next].bytes
      total += listed[next].bytes
      batch.push(await readPackageFile(root, listed[next].path))
    }
    const high = reviewSkillFiles(batch, { proseRules: () => false, linkFiles: false }).findings.filter((finding) => finding.severity === 'high')
    findings.push(...high)
    flagged.push(...batch.filter((file) => high.some((finding) => finding.path === file.path)))
    await new Promise((done) => setImmediate(done))
  }
  return { findings, files: flagged, skipped: skipped + listed.length - next }
}

const unscanned = (path: string, count: number, severity: 'warn' | 'medium'): SkillSecurityFinding[] => count > 0
  ? [{ code: 'unscanned', severity, path, line: 1, excerpt: String(count), detail: pick('文件过多或过大，有一部分没有审查', 'Too many or too large files; some were not reviewed') }]
  : []

const SEVERITY_ORDER = { high: 0, warn: 1, medium: 2 } as const

export async function packageReviewInput(packageRoot: string, fallbackName: string): Promise<PackageReviewInput> {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { name?: unknown; description?: unknown }
  const skills = await reviewPiPackageSkills(packageRoot, manifest)
  const listed = await listFiles(packageRoot, OWN_FILE_MAX, (path) => path !== 'node_modules')
  const own = await Promise.all(listed.files.map((file) => readPackageFile(packageRoot, file.path)))
  const code = reviewSkillFiles(own, { proseRules: () => false })
  const dependencies = await reviewDependencies(packageRoot)
  const seen = new Set<string>()
  const findings = [
    ...skills.findings, ...code.findings, ...dependencies.findings,
    ...unscanned('package.json', listed.skipped, 'warn'), ...unscanned('node_modules', dependencies.skipped, 'medium')
  ].filter((finding) => {
    const key = `${finding.severity}:${finding.code}:${finding.path}:${finding.line}`
    return !seen.has(key) && seen.add(key)
  }).sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  const review: SkillSecurityReview = {
    ...skills,
    ok: skills.ok && code.ok && dependencies.findings.length === 0,
    scannedFiles: own.length,
    scannedBytes: code.scannedBytes,
    findings: findings.slice(0, SKILL_SECURITY_MAX_FINDINGS),
    truncated: skills.truncated || code.truncated || findings.length > SKILL_SECURITY_MAX_FINDINGS
  }
  return {
    name: typeof manifest.name === 'string' && manifest.name ? manifest.name : fallbackName,
    description: typeof manifest.description === 'string' ? manifest.description : '',
    review,
    warnings: skillSecurityWarnings(review),
    files: [...own.filter((file) => isSkillCode(file.path) || isSkillProse(file.path)), ...dependencies.files]
  }
}

export const packageReviewFlagged = (input: Pick<PackageReviewInput, 'warnings' | 'review'>): boolean => input.warnings.length > 0 || input.review.truncated

export function packageReviewMessage(input: Pick<PackageReviewInput, 'name' | 'warnings' | 'review'>, modelReview?: SkillModelReview): string {
  const high = input.warnings.some((finding) => finding.severity === 'high')
  return [
    pick(`pi 插件包「${input.name}」已下载，还没有启用。内容审查发现 ${input.warnings.length} 类需要留意的写法${high ? '，其中有高危项' : ''}：`, `pi package "${input.name}" is downloaded but not enabled. The review found ${input.warnings.length} kinds of content to check${high ? ', including high-risk ones' : ''}:`),
    skillWarningText(input.warnings),
    ...(input.review.truncated ? [pick('命中较多，只列出了一部分。', 'Many hits; only some are listed.')] : []),
    ...(modelReview ? ['', formatSkillModelReview(modelReview)] : [pick('正常的包也可能误中，可以先让模型深度审查（会读技能和扩展代码）。', 'Normal packages can also trigger these; you can have the model review it first (it reads the skills and extension code).')])
  ].join('\n')
}

export const PACKAGE_REVIEW_OPTIONS = {
  get review() { return pick('先让模型深度审查（建议）', 'Have the model review it first (recommended)') },
  get install() { return pick('继续安装', 'Install anyway') },
  get cancel() { return pick('不装', 'Do not install') }
}

export type PackageReviewDecision = { approved: boolean; modelReview?: SkillModelReview; reply?: string }

export async function runPackageReviewDialog(input: {
  review: Pick<PackageReviewInput, 'name' | 'warnings' | 'review'>
  ask(request: { title: string; message: string; options: string[] }): Promise<{ value?: string; cancelled?: boolean }>
  modelReview(): Promise<SkillModelReview>
}): Promise<PackageReviewDecision> {
  const title = pick(`审查 pi 插件包「${input.review.name}」`, `Review pi package "${input.review.name}"`)
  let modelReview: SkillModelReview | undefined
  for (;;) {
    const options = modelReview
      ? [PACKAGE_REVIEW_OPTIONS.install, PACKAGE_REVIEW_OPTIONS.cancel]
      : [PACKAGE_REVIEW_OPTIONS.review, PACKAGE_REVIEW_OPTIONS.install, PACKAGE_REVIEW_OPTIONS.cancel]
    const answer = await input.ask({ title, message: packageReviewMessage(input.review, modelReview), options })
    if (!modelReview && answer.value === PACKAGE_REVIEW_OPTIONS.review) {
      modelReview = await input.modelReview()
      continue
    }
    if (answer.value === PACKAGE_REVIEW_OPTIONS.install) return { approved: true, ...(modelReview ? { modelReview } : {}) }
    const reply = answer.cancelled || answer.value === PACKAGE_REVIEW_OPTIONS.cancel ? undefined : answer.value?.trim() || undefined
    return { approved: false, ...(modelReview ? { modelReview } : {}), ...(reply ? { reply } : {}) }
  }
}
