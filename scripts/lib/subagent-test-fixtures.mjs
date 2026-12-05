import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function pollFor(predicate, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await sleep(20)
  }
  return predicate()
}

export function recordingRpcFactory(readState = () => ({})) {
  const created = []
  const createRpc = ({ cwd, args }) => {
    const handlers = new Map()
    const rpc = {
      cwd,
      args,
      commands: [],
      running: false,
      closed: false,
      on(event, listener) {
        handlers.set(event, [...(handlers.get(event) ?? []), listener])
        return rpc
      },
      spawn() { rpc.running = true },
      async command(type, payload) {
        rpc.commands.push({ type, payload })
        return { success: true, data: type === 'get_state' ? readState(args) : undefined }
      },
      async close() {
        rpc.running = false
        rpc.closed = true
      },
      emit(event, ...payload) {
        for (const listener of handlers.get(event) ?? []) listener(...payload)
      }
    }
    created.push(rpc)
    return rpc
  }
  return { created, createRpc }
}

export function promptRpcFactory(provider, id) {
  const created = []
  const createRpc = ({ cwd, args }) => {
    const handlers = new Map()
    const rpc = {
      cwd, args, prompts: [], running: false,
      on(event, listener) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); return rpc },
      spawn() { rpc.running = true },
      async command(type, payload) {
        if (type === 'get_state') return { success: true, data: { model: { provider, id }, thinkingLevel: 'high' } }
        if (type === 'prompt') rpc.prompts.push(payload?.message)
        return { success: true }
      },
      async close() { rpc.running = false },
      emit(event, ...payload) { for (const listener of handlers.get(event) ?? []) listener(...payload) }
    }
    created.push(rpc)
    return rpc
  }
  return { created, createRpc }
}

export function countedRpcFactory() {
  const created = []
  const createRpc = () => {
    const handlers = new Map()
    const rpc = {
      running: false, closed: false, closeCount: 0, commands: [],
      on(event, listener) {
        const list = handlers.get(event) ?? []
        list.push(listener)
        handlers.set(event, list)
        return rpc
      },
      spawn() { rpc.running = true },
      async command(type) {
        rpc.commands.push(type)
        if (type === 'get_state') return { success: true, data: {} }
        return { success: true }
      },
      async close() { rpc.running = false; rpc.closed = true; rpc.closeCount += 1 },
      emit(event, ...payload) { for (const listener of handlers.get(event) ?? []) listener(...payload) }
    }
    created.push(rpc)
    return rpc
  }
  return { created, createRpc }
}

export async function createKeepRepo(base, name, gitignore) {
  const repo = join(base, name)
  const git = (...args) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  })
  await mkdir(repo, { recursive: true })
  git('init', '-q')
  git('config', 'user.email', 'keep@example.invalid')
  git('config', 'user.name', 'keep')
  git('config', 'core.autocrlf', 'false')
  await writeFile(join(repo, '.gitignore'), gitignore)
  await writeFile(join(repo, 'a.txt'), 'base\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  return repo
}
