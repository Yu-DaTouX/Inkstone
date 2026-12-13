// 本机语音模型共享目录（格式 1），砚与砚台输入法共用。正式约定在 Yu-DaTouX/yantai-ime 的
// docs/shared-speech-models.md，改这里的布局或规则时两边同步。
// 每个程序只写自己的 holders/<app>.json 和新增的模型文件，没有多方同时改写的公共索引。
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SHARED_FORMAT = 1
export const SHARED_APP_ID = 'inkstone'

export function sharedSpeechDir() {
  if (process.env.YAN_SPEECH_DIR) return process.env.YAN_SPEECH_DIR
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  return join(base, 'yan-speech')
}

export const sharedModelsDir = () => join(sharedSpeechDir(), 'models')
export const sharedModelPath = (file) => join(sharedModelsDir(), file)

export async function sharedModelPresent(spec) {
  try {
    const info = await stat(sharedModelPath(spec.file))
    return info.isFile() && info.size === spec.bytes
  } catch {
    return false
  }
}

async function writeJsonAtomic(path, value) {
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`)
  try {
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

export async function ensureSharedLayout() {
  const root = sharedSpeechDir()
  await mkdir(join(root, 'models'), { recursive: true })
  await mkdir(join(root, 'holders'), { recursive: true })
  const marker = join(root, 'speech-store.json')
  const current = await readJson(marker)
  if (!current) await writeJsonAtomic(marker, { format: SHARED_FORMAT })
  else if (current.format !== SHARED_FORMAT) throw new Error(`共享模型目录格式 ${current.format} 不受支持`)
}

export function sidecarFor(spec) {
  return {
    format: SHARED_FORMAT,
    id: spec.id,
    name: spec.name,
    file: spec.file,
    bytes: spec.bytes,
    sha256: spec.sha256,
    family: spec.family,
    languages: spec.languages,
    license: spec.license,
    source: { repo: spec.repo, revision: spec.revision, url: spec.url }
  }
}

// 校验通过的临时文件落到共享目录；别的程序已先装好同一文件时保留它的，不覆盖
export async function adoptSharedModel(spec, partPath) {
  await ensureSharedLayout()
  const target = sharedModelPath(spec.file)
  if (await sharedModelPresent(spec)) await rm(partPath, { force: true })
  else await rename(partPath, target)
  const sidecar = `${target}.json`
  if (!(await readJson(sidecar))) await writeJsonAtomic(sidecar, sidecarFor(spec))
  await holdSharedModel(spec.file)
}

export async function holdSharedModel(file, app = SHARED_APP_ID) {
  await ensureSharedLayout()
  const path = join(sharedSpeechDir(), 'holders', `${app}.json`)
  const current = await readJson(path)
  const models = new Set(Array.isArray(current?.models) ? current.models.filter((item) => typeof item === 'string') : [])
  if (models.has(file) && current?.format === SHARED_FORMAT) return
  models.add(file)
  await writeJsonAtomic(path, { format: SHARED_FORMAT, app, models: [...models].sort() })
}

export async function sharedPartPath(file) {
  await ensureSharedLayout()
  return join(sharedModelsDir(), `${file}.${randomUUID()}.part`)
}
