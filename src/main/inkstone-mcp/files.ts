// 把 Agent 手边的文件转给砚：图片随消息直接发；和砚在同一台电脑上时给路径，让砚自己读；否则把小文本文件贴进消息。

import { readFile, realpath, stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import type { RemoteImageInput } from '../../shared/remote-protocol'
import { privateTransferFile } from './file-privacy'
import { pick } from '../../shared/ui-lang'
import { InkstoneError } from './connection'

export const MAX_TEXT = 20_000
const MAX_FILES = 10
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const IMAGE_TYPES: Record<string, RemoteImageInput['mimeType']> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

export interface Outgoing {
  text: string
  images: RemoteImageInput[]
  sent: Array<{ file: string; as: 'image' | 'path' | 'text' }>
}

// WSL 默认和 Windows 同名，但两边的路径对不上，不能当同一台
export function sameComputer(computerName: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!computerName && !env.WSL_DISTRO_NAME && computerName.toLowerCase() === hostname().toLowerCase()
}

function plainText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length))
  return '`'.repeat(longest + 1)
}

export async function prepareFiles(text: string, files: string[], local: boolean): Promise<Outgoing> {
  const out: Outgoing = { text, images: [], sent: [] }
  if (files.length > MAX_FILES) throw new InkstoneError(pick(`一次最多转发 ${MAX_FILES} 个文件`, `At most ${MAX_FILES} files per message`), 'bad_file')
  const paths: string[] = []
  const inline: string[] = []
  for (const given of files) {
    if (!isAbsolute(given)) throw new InkstoneError(pick(`文件要写绝对路径：${given}`, `Use an absolute path: ${given}`), 'bad_file')
    const path = await realpath(resolve(given)).catch(() => null)
    const info = path ? await stat(path).catch(() => null) : null
    if (!path || !info?.isFile()) throw new InkstoneError(pick(`找不到文件：${given}`, `File not found: ${given}`), 'bad_file')
    // 链接名看着普通、实际指向凭据的也算
    if (privateTransferFile(given) || privateTransferFile(path)) throw new InkstoneError(pick(`这个文件像是密钥或凭据，没有转发：${given}`, `This file looks like a key or credential and was not forwarded: ${given}`), 'secret_file')
    const mimeType = IMAGE_TYPES[extname(path).toLowerCase()]
    if (mimeType && info.size <= MAX_IMAGE_BYTES && out.images.length < MAX_IMAGES) {
      out.images.push({ mimeType, data: (await readFile(path)).toString('base64') })
      out.sent.push({ file: path, as: 'image' })
      continue
    }
    if (local) {
      paths.push(path)
      out.sent.push({ file: path, as: 'path' })
      continue
    }
    if (mimeType) throw new InkstoneError(pick(`图片一次最多 ${MAX_IMAGES} 张、每张不超过 2MB：${given}`, `At most ${MAX_IMAGES} images of up to 2 MB each: ${given}`), 'bad_file')
    const content = info.size <= MAX_TEXT * 4 ? plainText(await readFile(path)) : null
    if (content === null) {
      throw new InkstoneError(pick(
        `砚在另一台电脑上，只能转发图片和小的文本文件：${given}`,
        `Inkstone is on another computer, so only images and small text files can be forwarded: ${given}`
      ), 'bad_file')
    }
    const mark = fence(content)
    inline.push(`${pick('文件', 'File')} ${basename(path)}:\n${mark}\n${content}\n${mark}`)
    out.sent.push({ file: path, as: 'text' })
  }
  if (paths.length) out.text += `\n\n${pick('随消息转来的文件（在这台电脑上，需要时直接读）：', 'Files sent with this message (on this computer; read them as needed):')}\n${paths.map((path) => `- ${path}`).join('\n')}`
  if (inline.length) out.text += `\n\n${inline.join('\n\n')}`
  out.text = out.text.trim()
  if (out.text.length > MAX_TEXT) throw new InkstoneError(pick(`消息连同文件内容超过 ${MAX_TEXT} 个字符，没有发送`, `The message with file contents exceeds ${MAX_TEXT} characters and was not sent`), 'too_long')
  return out
}
