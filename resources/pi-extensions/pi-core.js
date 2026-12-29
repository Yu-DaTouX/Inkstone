import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function loadPiCore() {
  try {
    // @ts-ignore runtime-resolved pi core package
    return await import('@earendil-works/pi-coding-agent')
  } catch (error) {
    const index = process.argv[1] ? join(dirname(process.argv[1]), 'index.js') : ''
    if (!index || !existsSync(index)) throw error
    return await import(pathToFileURL(index).href)
  }
}

export function modelSeesImages(model) {
  return !(Array.isArray(model?.input) && !model.input.includes('image'))
}
