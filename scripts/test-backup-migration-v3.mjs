import './lib/test-isolate.mjs'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await withTestDir('inkstone-backup-v3-', async (root) => {
    const backup = await compile('src/main/data-backup.ts')
    const restore = await compile('src/main/data-restore.ts')
    const creds = await compile('src/main/backup-credentials.ts')

    const srcRoot = join(root, 'old-pc')
    const piAgent = join(srcRoot, 'pi-agent')
    const sessions = join(piAgent, 'sessions')
    const yan = join(srcRoot, 'yan')

    await mkdir(join(sessions, '--proj--'), { recursive: true })
    await mkdir(join(piAgent, 'skills', 'my-pi-skill'), { recursive: true })
    await mkdir(join(piAgent, 'prompts'), { recursive: true })
    await mkdir(join(yan, 'skills', 'my-yan-skill'), { recursive: true })
    await mkdir(join(yan, 'plugins', 'demo'), { recursive: true })
    await mkdir(join(yan, 'checkpoints'), { recursive: true })
    const memoryPath = 'memory/' + 'a'.repeat(64) + '.json'
    await mkdir(join(yan, 'memory'), { recursive: true })
    await writeFile(join(yan, memoryPath), JSON.stringify({ project: 'p1', items: [], jobs: [] }))

    await writeFile(join(sessions, '--proj--', 's1.jsonl'), '{"type":"session","id":"s1"}\n{"type":"message","message":{"role":"user","content":"hi"}}\n')
    await writeFile(join(piAgent, 'settings.json'), JSON.stringify({ retry: { maxRetries: 7 } }))
    await writeFile(join(piAgent, 'models.json'), JSON.stringify({ providers: { custom: {} } }))
    await writeFile(join(piAgent, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: join(yan, 'bin', 'yan-node.cmd') } } }))
    await writeFile(join(piAgent, 'trust.json'), JSON.stringify({ 'C:/Work': true }))
    await writeFile(join(piAgent, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'sk-test-secret' } }))
    await writeFile(join(piAgent, 'skills', 'my-pi-skill', 'SKILL.md'), '# pi skill\n')
    await writeFile(join(piAgent, 'prompts', 'daily.md'), '# daily\n')

    await writeFile(join(yan, 'desktop.json'), JSON.stringify({ theme: 'dark', cwd: 'D:\\OldPc\\Repo', projects: [{ id: 'p1', cwd: 'D:\\OldPc\\Repo' }], guardAllowRoots: ['D:\\OldPc\\Allow'] }))
    await writeFile(join(yan, 'skills', 'my-yan-skill', 'SKILL.md'), '# yan skill\n')
    await writeFile(join(yan, 'plugins', 'demo', 'config.json'), '{"enabled":true}')
    await writeFile(join(yan, 'checkpoints', 'cp1.json'), '{"ok":true}')
    await writeFile(join(yan, 'api-keys.json'), JSON.stringify({ openai: [{ id: 'k1', key: 'sk-vault-secret' }] }))

    const backupParent = join(root, 'backups')
    await mkdir(backupParent, { recursive: true })

    await writeFile(join(yan, 'remote-computers.json'), JSON.stringify({ computers: [{ token: 'fixture-controller-token' }] }))
    await writeFile(join(yan, 'relay-bridge.json'), JSON.stringify({ secret: 'fixture-host-secret',
      clients: [{ id: 'paired', revokedAt: null, kind: 'phone' }, { id: 'revoked', revokedAt: 1, kind: 'phone' }] }))
    await writeFile(join(yan, 'remote-devices.json'), JSON.stringify({ version: 1, devices:
      ['paired', 'revoked'].map(id => ({ id, tunnelClientId: id, revokedAt: null, tokenHash: 'b'.repeat(64), ssh: true, desktop: true, agent: true })) }))
    // 1. v3 backup with passphrase-encrypted credentials
    const readVault = async (file) => readFile(file, 'utf8').catch(() => null)
    let faulted = false
    const incomplete = await backup.createDataBackup(backupParent, sessions, yan, {
      piAgent,
      credentialPassphrase: 'backup-test-only',
      readVault: async file => {
        if (file === join(yan, 'api-keys.json') && !faulted) {
          faulted = true
          throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
        }
        return readVault(file)
      }
    }).catch(() => null)
    let included = false
    if (incomplete?.hasCredentials) {
      const encrypted = await readFile(join(incomplete.path, 'credentials.enc.json'), 'utf8')
      const payload = await creds.decryptCredentialBundle(encrypted, 'backup-test-only')
      included = Object.hasOwn(payload.vaultFiles, 'api-keys.json')
    }
    ok(faulted && (!incomplete || included), '指定导出凭据时不可静默漏掉已有项',
      JSON.stringify({ faulted, marked: incomplete?.hasCredentials, included }))

    const created = await backup.createDataBackup(backupParent, sessions, yan, {
      piAgent,
      credentialPassphrase: 'my-strong-passphrase',
      readVault
    })
    ok(created.hasCredentials === true, 'v3 备份标记包含加密凭据')
    const manifest = JSON.parse(await readFile(join(created.path, 'manifest.json'), 'utf8'))
    ok(manifest.version === 3, '启用 piAgent 时生成 v3 完整换机清单')
    ok(manifest.files.some((f) => f.path === 'pi-agent/settings.json'), '包含 pi-agent/settings.json')
    ok(manifest.files.some((f) => f.path === 'pi-agent/models.json'), '包含 pi-agent/models.json')
    ok(manifest.files.some((f) => f.path === 'pi-agent/mcp.json'), '包含 pi-agent/mcp.json')
    ok(manifest.files.some((f) => f.path === 'yan/skills/my-yan-skill/SKILL.md'), '包含 yan/skills')
    ok(manifest.files.some((f) => f.path === 'yan/plugins/demo/config.json'), '包含 yan/plugins')
    ok(manifest.files.some(f => f.path === 'yan/' + memoryPath) && backup.isCoreBackupPath('yan/' + memoryPath), '完整备份与更新前核心备份都包含记忆')
    ok(manifest.files.some((f) => f.path === 'credentials.enc.json'), '包含口令加密的 credentials.enc.json')
    ok(!manifest.files.some((f) => f.path.endsWith('auth.json') || f.path.endsWith('api-keys.json')), '绝不明文打包 auth.json 或 api-keys.json')
    const encRaw = await readFile(join(created.path, 'credentials.enc.json'), 'utf8')
    ok(!encRaw.includes('sk-test-secret') && !encRaw.includes('sk-vault-secret'), '加密文件中不含任何明文密钥')

    // 2. Wrong passphrase fails cleanly before creating apply directory
    const applyParent = join(root, 'new-pc')
    await mkdir(applyParent, { recursive: true })
    let wrongErr = ''
    try {
      await restore.restoreDataBackup(created.path, applyParent, [], { mode: 'apply', passphrase: 'wrong-passphrase' })
    } catch (e) {
      wrongErr = String(e?.message ?? e)
    }
    ok(wrongErr.includes('口令') || wrongErr.includes('passphrase'), '错误口令被明确拒绝', wrongErr)
    ok((await readdir(applyParent)).length === 0, '口令错误不创建半成品恢复目录')

    // 3. Correct passphrase restores full v3 data + credentials + cleans old PC paths
    const writtenVault = new Map()
    const applied = await restore.restoreDataBackup(created.path, applyParent, [], {
      mode: 'apply',
      passphrase: 'my-strong-passphrase',
      writeVault: async (file, content) => {
        writtenVault.set(file, content)
        await writeFile(file, content, 'utf8')
      }
    })
    ok(applied.applied === true, 'apply 模式产出完整独立根目录')
    ok(existsSync(join(applied.path, 'pi-agent', 'settings.json')), '还原了 pi-agent/settings.json')
    ok(existsSync(join(applied.path, 'yan', 'skills', 'my-yan-skill', 'SKILL.md')), '还原了 yan/skills')
    const restoredAuth = JSON.parse(await readFile(join(applied.path, 'pi-agent', 'auth.json'), 'utf8'))
    ok(restoredAuth.openai?.key === 'sk-test-secret', '口令正确解密并还原 auth.json')
    ok(writtenVault.get(join(applied.path, 'yan', 'remote-computers.json'))?.includes('fixture-controller-token') &&
      writtenVault.get(join(applied.path, 'yan', 'relay-bridge.json'))?.includes('fixture-host-secret') &&
      !encRaw.includes('fixture-controller-token') && !encRaw.includes('fixture-host-secret'), '远程两端身份仅由口令包带到新机凭据库')
    const restoredDevices = JSON.parse(await readFile(join(applied.path, 'yan', 'remote-devices.json'), 'utf8')).devices
    ok(restoredDevices.length === 1 && restoredDevices[0].tunnelClientId === 'paired' && restoredDevices[0].agent &&
      !restoredDevices[0].ssh && !restoredDevices[0].desktop, '只迁移有效的设备令牌哈希，保留 Agent 限制，不继承旧机 SSH 或桌面授权')
    const restoredVaultKey = join(applied.path, 'yan', 'api-keys.json')
    ok(writtenVault.get(restoredVaultKey)?.includes('sk-vault-secret'), '口令正确解密并通过 writeVault 写入新机凭据库')
    const restoredDesktop = JSON.parse(await readFile(join(applied.path, 'yan', 'desktop.json'), 'utf8'))
    ok(restoredDesktop.theme === 'dark' && restoredDesktop.projects.length === 0 && restoredDesktop.guardAllowRoots.length === 0, '保留主题并清洗旧机项目与白名单路径')
    const restoredMcp = JSON.parse(await readFile(join(applied.path, 'pi-agent', 'mcp.json'), 'utf8'))
    ok(restoredMcp.mcpServers.demo.command.includes(join(applied.path, 'yan')), 'mcp.json 中的旧数据目录前缀已重定位到新目录', restoredMcp.mcpServers.demo.command)

    // 4. AbortSignal cancels backup and leaves no partial folder
    const abortController = new AbortController()
    abortController.abort()
    let aborted = false
    try {
      await backup.createDataBackup(backupParent, sessions, yan, { piAgent, signal: abortController.signal })
    } catch (e) {
      aborted = e?.name === 'BackupAbortedError'
    }
    ok(aborted === true, 'AbortSignal 立即中止备份')
    ok((await readdir(backupParent)).length === 1, '中止后不留半残备份目录')

    // 5. listAutoBackups finds auto-backups cleanly
    const autoBase = join(root, 'auto-base')
    const autoCreated = await backup.createUpdateAutoBackup({ userData: autoBase, sessions, yan, piAgent })
    const listed = await backup.listAutoBackups([backup.autoBackupRoot(autoBase)])
    ok(listed.length === 1 && listed[0].path === autoCreated.path, 'listAutoBackups 能列出更新前自动备份', JSON.stringify(listed))

    // 6. Direct credential cipher roundtrip sanity
    const cipherText = await creds.encryptCredentialBundle({ version: 1, exportedAt: new Date().toISOString(), vaultFiles: { 'api-keys.json': '{"a":1}' } }, 'pass-1234')
    const plain = await creds.decryptCredentialBundle(cipherText, 'pass-1234')
    ok(plain.vaultFiles['api-keys.json'] === '{"a":1}', '凭据加密/解密往返一致')
  })
})
