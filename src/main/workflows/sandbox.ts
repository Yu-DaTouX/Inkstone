import { pick } from '../../shared/ui-lang'
import { createHash } from 'node:crypto'
import { Script, createContext, runInContext } from 'node:vm'
import { normalizeAgentCall, type WorkflowAgentOptions } from './agent-options'
import type { IoLine } from './journal'
import { normalizeModelCall, type WorkflowModelOptions } from './model-options'
import type { ProjectFiles } from './project-files'
import { forbiddenImportAt, WORKFLOW_SCRIPT_FILENAME, wrapWorkflowCode } from './script'

export type AgentReply = { ok: true; json: string } | { ok: false; stopped?: boolean; error: string }

export interface SandboxHost {
  agent(seq: number, prompt: string, options: WorkflowAgentOptions): Promise<AgentReply>
  model?(seq: number, prompt: string, options: WorkflowModelOptions): Promise<AgentReply>
  files?: ProjectFiles
  io?(line: Omit<IoLine, 'kind' | 'attempt' | 'at'>): void
  phase(title: string): void
  log(text: string): void
  fatal(message: string): void
}

export interface SandboxInput {
  code: string
  argsJson?: string
  maxAgents: number
  maxItems: number
  maxModels?: number
}

export type SandboxOutcome = { ok: true; json: string } | { ok: false; error: string }

// vm 上下文挡不住宿主对象：脚本拿到任何一个宿主的函数、Promise 或错误，都能顺着 constructor 执行宿主代码。
// 因此两侧只交换字符串，结果、错误和 Promise 一律在脚本自己的上下文里新建；要用的内置函数在脚本运行前先取好。
const PRELUDE = `(function install(host, maxItems) {
  'use strict'
  const { stringify, parse } = JSON
  const { apply } = Reflect
  const NativePromise = Promise
  const NativeError = Error
  const text = String
  const nativeThen = Promise.prototype.then
  const open = (reply) => {
    const box = parse(reply)
    if (!box.ok) throw new NativeError(box.error)
    return box.value
  }
  const crossed = (name, payload, done) => {
    try {
      return host[name](payload, done)
    } catch {
      throw new NativeError('Host call failed: ' + name)
    }
  }
  const call = (name, values, done) => open(crossed(name, stringify(values), done))
  const pending = (name, values) => {
    let resolve, reject
    const promise = new NativePromise((ok, fail) => { resolve = ok; reject = fail })
    call(name, values, (reply) => {
      try {
        resolve(open(reply))
      } catch (error) {
        reject(error)
      }
    })
    return promise
  }
  const fatal = (message) => call('fatal', [message])
  const RealDate = Date
  const block = (what) => fatal(what + ' is not available in workflow scripts, so that a resumed run repeats the same agent() calls; pass timestamps or seeds in through args')
  function WorkflowDate(...values) {
    if (!new.target) block('Date()')
    if (values.length === 0) block('new Date()')
    return Reflect.construct(RealDate, values, new.target)
  }
  WorkflowDate.prototype = RealDate.prototype
  Object.defineProperty(RealDate.prototype, 'constructor', { value: WorkflowDate, writable: true, configurable: true })
  Object.defineProperty(WorkflowDate, 'UTC', { value: RealDate.UTC })
  Object.defineProperty(WorkflowDate, 'parse', { value: RealDate.parse })
  Object.defineProperty(WorkflowDate, 'now', { value: () => block('Date.now()') })
  Object.defineProperty(globalThis, 'Date', { value: WorkflowDate, writable: false, configurable: false, enumerable: false })
  Object.defineProperty(Math, 'random', { value: () => block('Math.random()'), writable: false, configurable: false })
  const settle = (value) => Promise.resolve(value).then((result) => (result === undefined ? null : result), () => null)
  const listOf = (value, name) => {
    if (value === null || value === undefined || typeof value[Symbol.iterator] !== 'function' || typeof value === 'string') throw new TypeError(name + '() needs an array')
    const items = Array.from(value)
    if (items.length > maxItems) fatal(name + '() got ' + items.length + ' items; a single parallel()/pipeline() call takes at most ' + maxItems + '. Split the list into batches.')
    return items
  }
  function agent(prompt, options) {
    return pending('agent', [prompt, options])
  }
  function parallel(tasks) {
    const items = listOf(tasks, 'parallel')
    return Promise.all(items.map((task) => {
      try {
        return settle(typeof task === 'function' ? task() : task)
      } catch {
        return null
      }
    }))
  }
  function pipeline(list, fn) {
    if (typeof fn !== 'function') throw new TypeError('pipeline(items, fn) needs a function as the second argument')
    const items = listOf(list, 'pipeline')
    return Promise.all(items.map((item, index) => {
      try {
        return settle(fn(item, index))
      } catch {
        return null
      }
    }))
  }
  function model(prompt, options) {
    return pending('model', [prompt, options])
  }
  function readText(path) {
    return new NativePromise((resolve) => resolve(call('readText', [path])))
  }
  function writeText(path, content) {
    return new NativePromise((resolve) => resolve(call('writeText', [path, content])))
  }
  function listFiles(dir, glob) {
    return new NativePromise((resolve) => resolve(call('listFiles', [dir, glob])))
  }
  function phase(title) {
    call('phase', [text(title)])
  }
  function log(value) {
    call('log', [typeof value === 'string' ? value : text(stringify(value))])
  }
  const reasonOf = (error) => {
    try {
      const own = error !== null && typeof error === 'object'
      return { message: text(own ? error.message ?? error : error), stack: own ? text(error.stack ?? '') : '' }
    } catch {
      return { message: 'The script threw a value that cannot be read', stack: '' }
    }
  }
  const drive = (promise, done) => {
    const finish = (value) => {
      let json
      try {
        json = stringify(value === undefined ? null : value)
      } catch (error) {
        done('unserializable', reasonOf(error).message, '')
        return
      }
      done('ok', json === undefined ? 'null' : json, '')
    }
    const fail = (error) => {
      const { message, stack } = reasonOf(error)
      done('error', message, stack)
    }
    apply(nativeThen, promise, [finish, fail])
  }
  return { api: { agent, model, readText, writeText, listFiles, parallel, pipeline, phase, log }, drive, parse }
})`

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function withLine(message: string, stack: string): string {
  const line = new RegExp(`${WORKFLOW_SCRIPT_FILENAME}:(\\d+)`).exec(stack)?.[1]
  return line ? `${message}（${WORKFLOW_SCRIPT_FILENAME} 第 ${line} 行）` : message
}

type HostCall = (payload: string, done?: (reply: string) => void) => string

const failure = (message: string): string => JSON.stringify({ ok: false, error: message })

export async function runWorkflowSandbox(input: SandboxInput, host: SandboxHost): Promise<SandboxOutcome> {
  if (forbiddenImportAt(input.code) >= 0) return { ok: false, error: pick('工作流脚本不能加载模块', 'Workflow scripts cannot load modules') }
  // 用无原型对象当全局：普通对象会让脚本从全局的 constructor 摸到宿主的 Object
  const context = createContext(Object.create(null) as object, { name: 'workflow', codeGeneration: { strings: false, wasm: false } })
  let seq = 0
  let modelSeq = 0
  const maxModels = input.maxModels ?? 0
  let fatal: string | null = null
  const fail = (message: string): never => {
    if (!fatal) {
      fatal = message
      host.fatal(message)
    }
    throw new Error(message)
  }
  const expose = (run: (values: unknown[], done: (reply: string) => void) => unknown): HostCall => (payload, done) => {
    try {
      const value = run(JSON.parse(payload) as unknown[], done ?? (() => undefined))
      return JSON.stringify({ ok: true, value })
    } catch (error) {
      return failure(errorText(error))
    }
  }
  const deliver = (reply: Promise<AgentReply>, done: (reply: string) => void): void => {
    void reply.then(
      (result) => {
        if (result.ok) done(`{"ok":true,"value":${result.json}}`)
        else done(result.stopped ? '{"ok":true,"value":null}' : failure(result.error))
      },
      (error: unknown) => done(failure(errorText(error)))
    )
  }
  const clip = (value: unknown): string => (typeof value === 'string' ? value : String(value)).slice(0, 300)
  const files = (): ProjectFiles => {
    if (!host.files) throw new Error(pick('这个运行没有项目目录，readText / writeText / listFiles 不可用', 'This run has no project folder; readText / writeText / listFiles are not available'))
    return host.files
  }
  const io = (line: Omit<IoLine, 'kind' | 'attempt' | 'at'>): void => {
    try {
      host.io?.(line)
    } catch {
    }
  }
  const fileCall = <T>(op: IoLine['op'], path: unknown, run: () => T, describe: (value: T) => Omit<IoLine, 'kind' | 'attempt' | 'at' | 'op'>): T => {
    try {
      const value = run()
      io({ op, ...describe(value) })
      return value
    } catch (error) {
      const message = errorText(error)
      io({ op, path: clip(path ?? '.'), error: message.slice(0, 500) })
      throw new Error(message)
    }
  }
  const normalized = <T>(normalize: () => T): T => {
    try {
      return normalize()
    } catch (error) {
      return fail(errorText(error))
    }
  }
  const bridge: Record<string, HostCall> = {
    fatal: expose(([message]) => fail(String(message))),
    phase: expose(([title]) => host.phase(String(title).slice(0, 120))),
    log: expose(([text]) => host.log(String(text).slice(0, 500))),
    agent: expose(([prompt, options], done) => {
      const call = normalized(() => normalizeAgentCall(prompt, options))
      if (seq >= input.maxAgents) fail(`超过单次运行最多 ${input.maxAgents} 个 agent() 调用的上限；把工作拆成几次运行`)
      const at = seq
      seq += 1
      deliver(host.agent(at, call.prompt, call.options), done)
    }),
    model: expose(([prompt, options], done) => {
      if (!host.model) return fail(pick('这个运行没有接上直接模型调用，model() 不可用', 'This run has no direct model call host; model() is not available'))
      const call = normalized(() => normalizeModelCall(prompt, options))
      if (modelSeq >= maxModels) fail(pick(`超过单次运行最多 ${maxModels} 个 model() 调用的上限；把工作拆成几次运行`, `Over the limit of ${maxModels} model() calls per run; split the work into several runs`))
      const at = modelSeq
      modelSeq += 1
      deliver(host.model(at, call.prompt, call.options), done)
    }),
    readText: expose(([path]) => fileCall('read', path, () => {
      const text = files().readText(path)
      return { text, path: files().relativeOf(path) }
    }, (value) => ({ path: value.path, bytes: Buffer.byteLength(value.text, 'utf8') })).text),
    writeText: expose(([path, text]) => fileCall('write', path, () => files().writeText(path, text), (value) => ({
      path: value.path,
      bytes: value.bytes,
      sha: createHash('sha256').update(String(text)).digest('hex').slice(0, 16)
    }))),
    listFiles: expose(([dir, glob]) => fileCall('list', dir, () => files().listFiles(dir ?? undefined, glob ?? undefined), (value) => ({
      path: dir === undefined || dir === null || dir === '' ? '.' : files().relativeOf(dir) || '.',
      count: value.length
    })))
  }
  const install = runInContext(PRELUDE, context, { filename: 'workflow-prelude.js' }) as (host: unknown, maxItems: number) => {
    api: Record<string, unknown>
    drive(promise: unknown, done: (state: 'ok' | 'unserializable' | 'error', text: string, stack: string) => void): void
    parse(text: string): unknown
  }
  const { api, drive, parse } = install(bridge, input.maxItems)
  for (const name of ['agent', 'model', 'readText', 'writeText', 'listFiles', 'parallel', 'pipeline', 'phase', 'log'] as const) {
    Object.defineProperty(context, name, { value: api[name], writable: false, configurable: false, enumerable: false })
  }
  Object.defineProperty(context, 'args', { value: input.argsJson === undefined ? undefined : parse(input.argsJson), writable: false, configurable: false, enumerable: false })
  try {
    const script = new Script(wrapWorkflowCode(input.code), { filename: WORKFLOW_SCRIPT_FILENAME })
    const running: unknown = script.runInContext(context)
    // 不能直接 await 脚本的 Promise：那会把宿主的回调交给脚本可改写的 then
    return await new Promise<SandboxOutcome>((resolve) => drive(running, (state, text, stack) => {
      if (state === 'ok') resolve(fatal ? { ok: false, error: fatal } : { ok: true, json: text })
      else if (state === 'unserializable') resolve({ ok: false, error: fatal ?? pick(`脚本的返回值不能转成 JSON：${text}`, `The script's return value cannot be converted to JSON: ${text}`) })
      else resolve({ ok: false, error: fatal ?? withLine(text, stack) })
    }))
  } catch (error) {
    return { ok: false, error: fatal ?? (error instanceof Error ? withLine(error.message, error.stack ?? '') : '脚本无法启动') }
  }
}
