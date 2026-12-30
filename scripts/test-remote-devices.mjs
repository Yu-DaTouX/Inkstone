import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runRemoteDeviceTests(ok, await compile('src/main/remote-devices.ts'))
})

export async function runRemoteDeviceTests(ok, { RemoteDeviceStore }) {
  const { mkdtemp, mkdir, rename, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-conc-'))
    const store = new RemoteDeviceStore(dir)
    await store.list()
    const pairing = store.startPairing()
    const results = await Promise.all([
      store.pair(pairing.code, '并发 A'),
      store.pair(pairing.code, '并发 B')
    ])
    const succeeded = results.filter((r) => r.ok)
    ok(succeeded.length === 1, '并发配对同一个码：只有一次成功（一次性码）', `成功 ${succeeded.length} 次`)
    const accepted = await Promise.all(succeeded.map((r) => store.authenticate(r.token)))
    ok(accepted.filter(Boolean).length === succeeded.length, '配对成功后签发的令牌可用')
    const list = await store.list()
    ok(list.length === 1, '设备表里只有一台设备', String(list.length))
    const disk = JSON.parse(await readFile(join(dir, 'remote-devices.json'), 'utf8'))
    ok(disk.devices.length === 1, '磁盘上也只有一台设备', String(disk.devices.length))
    const loser = results.find((r) => !r.ok)
    ok(loser?.error === 'no_pairing', '后到的请求看到「没有正在进行的配对」', loser?.error)
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-limit-'))
    const store = new RemoteDeviceStore(dir)
    await store.list()
    for (let i = 0; i < 20; i += 1) {
      const pairing = store.startPairing()
      const result = await store.pair(pairing.code, `设备 ${i}`)
      if (!result.ok) throw new Error(`准备 20 台设备时第 ${i} 次失败：${result.error}`)
    }
    const pairing = store.startPairing()
    const full = await store.pair(pairing.code, '第 21 台')
    ok(full.ok === false && full.error === 'device_limit', '超过设备上限时明确报 device_limit', full.error)
    ok(store.currentPairing() !== null, '没名额时配对码不被消费（用户可清理后重试）')
    const disk = JSON.parse(await readFile(join(dir, 'remote-devices.json'), 'utf8'))
    ok(disk.devices.length === 20, '磁盘上仍只有 20 台设备', String(disk.devices.length))
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-fail-'))
    const store = new RemoteDeviceStore(dir)
    await store.list()
    await mkdir(join(dir, 'remote-devices.json'), { recursive: true })
    let firstRejected = false
    try {
      const pairing = store.startPairing()
      await store.pair(pairing.code, '第一次失败')
    } catch {
      firstRejected = true
    }
    ok(firstRejected, '写盘失败会如实抛错（不假装成功）')
    ok((await store.list()).length === 0, '写盘失败的设备不进内存（不会在下次保存时偷偷生效）')
    await rename(join(dir, 'remote-devices.json'), join(dir, 'obstacle-removed'))
    const pairing = store.startPairing()
    const repaired = await store.pair(pairing.code, '修复后')
    ok(repaired.ok === true, '阻碍解除后队列能继续保存（不被一次失败毒化）', JSON.stringify(repaired))
    const disk = JSON.parse(await readFile(join(dir, 'remote-devices.json'), 'utf8'))
    ok(disk.devices.length === 1 && disk.devices[0].name === '修复后', '磁盘上是修复后那台设备')
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-brute-'))
    const store = new RemoteDeviceStore(dir)
    await store.list()
    const pairing = store.startPairing()
    const wrong = pairing.code === '000000' ? '111111' : '000000'
    const errors = []
    for (let i = 0; i < 5; i += 1) {
      const result = await store.pair(wrong, '暴力枚举')
      errors.push(result.ok ? 'ok' : result.error)
    }
    ok(errors.slice(0, 4).every((e) => e === 'invalid_code'), '前四次输错返回 invalid_code', errors.join(','))
    ok(errors[4] === 'too_many_attempts', '第五次输错返回 too_many_attempts', errors[4])
    ok(store.currentPairing() === null, '输错到上限后配对码作废')
    const afterVoid = await store.pair(pairing.code, '正确的码')
    ok(afterVoid.ok === false && afterVoid.error === 'no_pairing', '作废后即使输入正确的码也配不上', JSON.stringify(afterVoid))
    ok((await store.list()).length === 0, '暴力枚举没有产生任何设备')
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-expire-'))
    let clock = 1_000_000
    const store = new RemoteDeviceStore(dir, () => clock)
    await store.list()
    const pairing = store.startPairing()
    clock = pairing.expiresAt
    const expired = await store.pair(pairing.code, '过期设备')
    ok(expired.ok === false && expired.error === 'expired', '配对码到期后返回 expired', JSON.stringify(expired))
    ok(store.currentPairing() === null, '过期的配对码被清除')
    const again = await store.pair(pairing.code, '过期设备')
    ok(again.ok === false && again.error === 'no_pairing', '过期后再试得到 no_pairing', JSON.stringify(again))

    const second = store.startPairing()
    clock = second.expiresAt - 1
    const live = await store.pair(second.code, '临界设备')
    ok(live.ok === true, '到期前一刻仍可配对', JSON.stringify(live))
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-roles-'))
    const now = () => 1000 // 固定在首次 lastSeen 后台写入阈值以内，避免两个存储实例同时写盘
    const store = new RemoteDeviceStore(dir, now)
    const program = await store.pair(store.startPairing().code, '旧连接', 'client-a')
    const phone = await store.pair(store.startPairing().code, '手机', 'client-b')
    ok(program.ok && phone.ok, '准备：程序和手机分别配对')
    await store.markAgent(program.device.id)
    await store.renameDevice(program.device.id, '助手')

    const reloaded = new RemoteDeviceStore(dir, now)
    const agent = await reloaded.authenticate(program.token)
    ok(agent?.id === program.device.id && agent.agent === true && agent.name === '助手', '旧连接标为程序后，改名和重载都保留程序身份')
    const records = await reloaded.list()
    ok(records.length === 2 && [agent, ...records].every((item) => !('token' in item) && !('tokenHash' in item)), '认证摘要和设备列表不包含令牌或摘要值')
    ok(await reloaded.revoke(program.device.id), '撤销程序设备')

    const reopened = new RemoteDeviceStore(dir, now)
    ok(await reopened.authenticate(program.token) === null, '再次重载后已撤销的程序令牌仍不可用')
    const mobile = await reopened.authenticate(phone.token)
    ok(mobile?.id === phone.device.id && !mobile.agent && mobile.tunnelClientId === 'client-b', '另一台手机保留独立身份和隧道关联')
  }

  {
    const dir = await mkdtemp(join(tmpdir(), 'yan-devices-revoke-'))
    const store = new RemoteDeviceStore(dir)
    await store.list()
    const pairing = store.startPairing()
    const paired = await store.pair(pairing.code, '待撤销设备')
    ok(paired.ok === true, '准备：配对一台设备')

    const other = store.startPairing()
    const second = await store.pair(other.code, '第二台设备')
    ok(second.ok === true, '准备：配对第二台设备')
    const revoked = await store.revoke(second.device.id)
    ok(revoked === true, '撤销返回成功')
    const diskAfterRevoke = JSON.parse(await readFile(join(dir, 'remote-devices.json'), 'utf8'))
    ok(
      diskAfterRevoke.devices.find((d) => d.id === second.device.id)?.revokedAt !== null,
      '撤销已落盘（重启后不会复活）'
    )
    ok((await store.authenticate(second.token)) === null, '撤销后的令牌认不出来')

    await rename(join(dir, 'remote-devices.json'), join(dir, 'backup.json'))
    await mkdir(join(dir, 'remote-devices.json'), { recursive: true })
    let revokeRejected = false
    try {
      await store.revoke(paired.device.id)
    } catch {
      revokeRejected = true
    }
    ok(revokeRejected, '撤销写盘失败会如实抛错')
    const stillActive = (await store.list()).find((d) => d.id === paired.device.id)
    ok(stillActive?.revokedAt === null, '**撤销失败时内存保持未撤销**（不会出现「界面说失败、进程内却已失效」）')
    ok((await store.authenticate(paired.token)) !== null, '撤销失败后令牌仍然可用（状态一致）')
  }
}
