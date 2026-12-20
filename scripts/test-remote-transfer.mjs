import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'

const { planTransfer, sftpEnvironment, transferFile } = await importTestBundle({ entryPoints: ['src/main/remote-transfer.ts'] })
await withTestDir('remote-transfer-', async root => {
  const local = join(root, 'local')
  const remote = join(root, '远端 files')
  await mkdir(local)
  await mkdir(remote)
  const bytes = Buffer.from('abc\0🙂\n'.repeat(30000))
  const file = join(local, '测试 1.bin')
  await writeFile(file, bytes)
  const plan = (direction, name = '测试 1.bin', path = join(remote, '文件 1.bin')) => planTransfer(local, { direction, local: name, remote: path })
  for (const bad of ['../other', 'auth.json', '.ssh/id_ed25519', 'foo\nbar', 'folder/../b', '*.zip', 'name"']) {
    assert.throws(() => plan('upload', bad))
    assert.throws(() => plan('download', 'ok', '/tmp/' + bad))
  }
  assert.throws(() => plan('download', 'ok', 'relative'))
  assert.throws(() => plan('upload', join(root, 'other')))
  await assert.rejects(transferFile(plan('download'), async () => assert.fail()), /already exists/)
  await assert.rejects(transferFile(plan('download', 'bad'), async dir => {
    await writeFile(join(dir, 'payload'), bytes)
    await writeFile(join(dir, 'verify'), 'different')
  }), /SHA-256/)
  assert.equal(existsSync(join(local, 'bad')), false)
  let attempts = 0
  await transferFile(plan('download', 'retried'), async (dir, commands) => {
    if (++attempts === 1) {
      await writeFile(join(dir, 'payload'), bytes.subarray(0, 200))
      throw new Error('Connection reset')
    }
    assert.match(commands[0], /^get -a /)
    await writeFile(join(dir, 'payload'), bytes)
    await writeFile(join(dir, 'verify'), bytes)
  })
  assert.equal(attempts, 2)
  assert.deepEqual(await readFile(join(local, 'retried')), bytes)
  const sending = new AbortController()
  const actions = []
  await assert.rejects(transferFile(plan('upload'), async (_dir, commands, signal) => {
    actions.push(commands[0].split(' ')[0])
    if (commands[0].startsWith('put ')) sending.abort()
    signal.throwIfAborted()
  }, sending.signal), /abort/i)
  assert.deepEqual(actions, ['put', 'rm'])
  let publishes = 0
  await assert.rejects(transferFile(plan('upload'), async (dir, commands) => {
    if (commands[0].startsWith('put ')) await writeFile(join(dir, 'verify'), bytes)
    if (commands[0].startsWith('ln ')) {
      publishes++
      throw new Error('Connection reset')
    }
  }), /Cannot confirm publication/)
  assert.equal(publishes, 1)
  const controller = new AbortController()
  await assert.rejects(transferFile(plan('download', 'cancelled'), async () => { controller.abort(); controller.signal.throwIfAborted() }, controller.signal), /abort/i)
  assert.equal(existsSync(join(local, 'cancelled')), false)
  assert.ok(!(await readdir(local)).some(name => name.startsWith('.inkstone-')))
  console.log('路径限制、中断重试、取消、校验失败和不覆盖通过')

  // -D runs the local OpenSSH subsystem on stdio; no network, sshd or key material.
  const win = process.platform === 'win32'
  const dir = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'OpenSSH')
  const client = win ? join(dir, 'sftp.exe') : '/usr/bin/sftp'
  const server = win ? join(dir, 'sftp-server.exe') : '/usr/lib/openssh/sftp-server'
  const env = sftpEnvironment()
  if (win && process.env.ProgramData) {
    const key = Object.keys(env).find(name => name.toLowerCase() === 'programdata')
    assert.equal(env[key], process.env.ProgramData, 'Windows OpenSSH 启动需要 ProgramData')
  }
  if (!existsSync(client) || !existsSync(server)) {
    console.log('跳过本机 SFTP 子系统：未安装')
    return
  }
  const batch = (cwd, commands) => new Promise((done, fail) => {
    const child = spawn(client, ['-q', '-b', '-', '-D', server.replaceAll('\\', '/')], { cwd, env, windowsHide: true, timeout: 15000 })
    let stderr = ''
    child.stdout.resume()
    child.stderr.on('data', c => { stderr += c })
    child.once('error', fail)
    child.once('close', code => code === 0 ? done() : fail(new Error(`SFTP ${code}: ${stderr}`)))
    child.stdin.on('error', () => {})
    child.stdin.end(commands.join('\n') + '\n')
  })
  const interruptOnce = direction => {
    let interrupted = false
    return async (cwd, commands) => {
      if (!interrupted) {
        interrupted = true
        const prefix = bytes.subarray(0, Math.floor(bytes.length / 2))
        if (direction === 'upload') {
          await writeFile(join(cwd, 'prefix'), prefix)
          await batch(cwd, [commands[0].replace('put payload ', 'put prefix ')])
        } else await writeFile(join(cwd, 'payload'), prefix)
        throw new Error('Connection lost')
      }
      if (/^(put|get) /.test(commands[0])) assert.match(commands[0], / -a /)
      await batch(cwd, commands)
    }
  }
  const sent = await transferFile(plan('upload'), interruptOnce('upload'))
  assert.equal(sent.bytes, bytes.length)
  assert.deepEqual(await readFile(join(remote, '文件 1.bin')), bytes)
  await writeFile(file, 'changed')
  await assert.rejects(transferFile(plan('upload'), batch), /publication/)
  const received = await transferFile(plan('download', '取回.bin'), interruptOnce('download'))
  assert.equal(received.sha256, sent.sha256)
  assert.deepEqual(await readFile(join(local, '取回.bin')), bytes)
  assert.deepEqual(await readdir(remote), ['文件 1.bin'])
  console.log('OpenSSH SFTP 真实子系统：中文路径、模拟中断后双向续传、二进制校验及防覆盖通过')
})
