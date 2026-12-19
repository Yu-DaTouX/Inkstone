import { existsSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pick } from '../shared/ui-lang'
import { atomicWriteFile } from './atomic-write'
import { PI_AGENT_DIR } from './paths'

const file = join(PI_AGENT_DIR, 'AGENTS.md')
const limit = 64_000
let saving = false

function validate(content: unknown): asserts content is string {
  if (typeof content !== 'string' || content.length > limit || content.includes('\0')) {
    throw new Error(pick('全局指令须为不超过 64000 字符的文本', 'Global instructions must be text of at most 64,000 characters'))
  }
}

export async function readGlobalInstructions(): Promise<string | null> {
  if (existsSync(join(PI_AGENT_DIR, 'AGENTS.override.md'))) {
    throw new Error(pick('AGENTS.override.md 优先于 AGENTS.md，请先检查该文件', 'Check AGENTS.override.md first; it takes precedence over AGENTS.md'))
  }
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!stat) {
    if (existsSync(join(PI_AGENT_DIR, 'CLAUDE.md')) || existsSync(join(PI_AGENT_DIR, 'CLAUDE.MD'))) {
      throw new Error(pick('已使用全局 CLAUDE.md，请先手动迁移到 AGENTS.md', 'Migrate your global CLAUDE.md to AGENTS.md first'))
    }
    return null
  }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit * 4) {
    throw new Error(pick('仅支持直接编辑普通小型 AGENTS.md 文件', 'Only small, regular AGENTS.md files can be edited here'))
  }
  const content = await readFile(file, 'utf8')
  validate(content)
  return content
}

export async function saveGlobalInstructions(content: unknown, original: unknown): Promise<void> {
  validate(content)
  if (saving) throw new Error(pick('正在保存，请稍后重试', 'Save in progress; retry shortly'))
  saving = true
  try {
    if (await readGlobalInstructions() !== original) {
      throw new Error(pick('文件已在别处修改，请复制草稿后重新打开编辑器', 'File changed elsewhere. Copy your draft and reopen the editor.'))
    }
    await atomicWriteFile(file, content, { mode: 0o600 })
  } finally {
    saving = false
  }
}
