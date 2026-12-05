import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

export function startPiTest(cli, args, { cwd, env, settleTimeoutMs = 30_000 }) {
  const child = spawn(process.execPath, [cli, '--mode', 'rpc', ...args], {
    cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  })
  const rpc = { child, frames: [], stderr: '', pending: new Map(), seq: 0, exited: null, buffer: '' }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (part) => {
    rpc.buffer += part
    let index
    while ((index = rpc.buffer.indexOf('\n')) >= 0) {
      const line = rpc.buffer.slice(0, index)
      rpc.buffer = rpc.buffer.slice(index + 1)
      if (!line.trim()) continue
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      rpc.frames.push(frame)
      if (frame.type === 'response') {
        const pending = rpc.pending.get(String(frame.id))
        if (pending) { rpc.pending.delete(String(frame.id)); clearTimeout(pending.timer); pending.resolve(frame) }
      }
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (part) => { rpc.stderr += part })
  child.on('exit', (code, signal) => {
    rpc.exited = { code, signal }
    for (const pending of rpc.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(`pi exited (${code}) while waiting: ${rpc.stderr.slice(-800)}`))
    }
    rpc.pending.clear()
  })
  rpc.command = (type, params = {}, timeoutMs = 30000) => new Promise((resolveCommand, rejectCommand) => {
    if (rpc.exited) return rejectCommand(new Error(`pi already exited (${rpc.exited.code})`))
    const id = String(++rpc.seq)
    const timer = setTimeout(() => {
      rpc.pending.delete(id)
      rejectCommand(new Error(`RPC timeout: ${type}: ${rpc.stderr.slice(-800)}`))
    }, timeoutMs)
    rpc.pending.set(id, {
      timer,
      resolve: (value) => { clearTimeout(timer); resolveCommand(value) },
      reject: (error) => { clearTimeout(timer); rejectCommand(error) }
    })
    child.stdin.write(`${JSON.stringify({ id, type, ...params })}\n`)
  })
  rpc.waitSettled = async (after, timeoutMs = settleTimeoutMs) => {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      if (rpc.frames.slice(after).some((frame) => frame.type === 'agent_settled')) return
      if (rpc.exited) throw new Error(`pi exited before settling (${rpc.exited.code}): ${rpc.stderr.slice(-800)}`)
      await delay(20)
    }
    throw new Error(`pi did not settle: ${rpc.stderr.slice(-800)}`)
  }
  rpc.stop = async () => {
    if (rpc.exited) return
    const exited = new Promise((done) => child.once('exit', done))
    try { child.stdin.end() } catch { }
    const timer = setTimeout(() => child.kill(), 3000)
    await exited
    clearTimeout(timer)
  }
  return rpc
}
