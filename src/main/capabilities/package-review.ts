import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pick } from '../../shared/ui-lang'
import { skillSecurityWarnings, skillWarningText, type SkillSecurityFinding, type SkillSecurityReview } from '../../shared/skill-security'
import { reviewPiPackageSkills } from './pi-package-smoke'
import { formatSkillModelReview, type SkillModelReview } from './skill-model-review'

const MODEL_FILE_EXT = /\.(?:md|markdown|txt|json|js|mjs|cjs|ts|mts|cts|py|sh|ps1|bat|cmd)$/i
const MODEL_FILE_MAX = 2000
const MODEL_FILE_BYTES = 4 * 1024 * 1024

export interface PackageReviewInput {
  name: string
  description: string
  review: SkillSecurityReview
  warnings: SkillSecurityFinding[]
  files: { path: string; content: Uint8Array }[]
}

async function packageFiles(root: string): Promise<{ path: string; content: Uint8Array }[]> {
  const out: { path: string; content: Uint8Array }[] = []
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (out.length >= MODEL_FILE_MAX) return
      if (entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await visit(full)
      else if (entry.isFile() && MODEL_FILE_EXT.test(entry.name) && (await lstat(full)).size <= MODEL_FILE_BYTES) {
        out.push({ path: relative(root, full).replaceAll('\\', '/'), content: new Uint8Array(await readFile(full)) })
      }
    }
  }
  await visit(root)
  return out
}

export async function packageReviewInput(packageRoot: string, fallbackName: string): Promise<PackageReviewInput> {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { name?: unknown; description?: unknown }
  const review = await reviewPiPackageSkills(packageRoot, manifest)
  return {
    name: typeof manifest.name === 'string' && manifest.name ? manifest.name : fallbackName,
    description: typeof manifest.description === 'string' ? manifest.description : '',
    review,
    warnings: skillSecurityWarnings(review),
    files: await packageFiles(packageRoot)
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
