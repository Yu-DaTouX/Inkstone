;(async () => {
  const out = []
  const probe = window.__yanProbe
  const { wait: sleep, lastJson } = probe
  const ok = probe.checkLines(out, true)
  const log = (s) => out.push(String(s))
  const store = window.__yanStore
  const early = (msg) => {
    out.push(msg)
    return out.join('\n')
  }
  if (!store) return early('  ⤺ 跳过：没有 window.__yanStore（探针没被注入）')

  const runCli = probe.cliRunner(store, 30000)

  const looksLikeStack = (text) => /\n\s+at\s+\S/.test(text) || /\bat\s+\S+\s+\(\S+:\d+:\d+\)/.test(text)
  const readJsonFile = (path) => probe.readJsonFile(runCli, path)
  const writeJson = async (name, value) => {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(value))))
    const res = await runCli(
      `node -e "const fs=require('fs'),p=require('path');fs.writeFileSync(p.join(require('os').tmpdir(),'yan-mcp-probe-${name}'),Buffer.from('${b64}','base64'))"`
    )
    return res.exitCode === 0
  }

  log('=== yan mcp describe / call（宿主链路 + 真 MCP 服务，cost 0）===')

  try {
    const previousMode = store.getState().settings?.permissionMode
    if (previousMode !== 'all') await store.getState().patchSettings({ permissionMode: 'all' })
    const mode = store.getState().settings?.permissionMode
    log(`  权限档：${previousMode} → ${mode}（本场景只验 CLI 契约，审批卡由 capmcp / permissions 验收）`)
    if (!ok(mode === 'all', '已切到「不受限制」档，yan mcp call 不再弹审批卡', String(mode))) return out.join('\n')

    let ready = false
    for (let i = 0; i < 60; i++) {
      if (store.getState().conn === 'ready') {
        ready = true
        break
      }
      await sleep(500)
    }
    if (!ok(ready, '宿主已就绪（conn=ready）')) return out.join('\n')

    const tmpDirRes = await runCli(`node -e "process.stdout.write(require('os').tmpdir())"`)
    const tmpLines = String(tmpDirRes.output)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    const TMPDIR = tmpLines[tmpLines.length - 1] || '.'
    const tmpFile = (name) => `${TMPDIR}\\yan-mcp-probe-${name}`
    log(`  临时目录：${TMPDIR}`)

    log('--- 1. mcp describe ---')
    const described = await runCli('yan mcp describe --server fixture --tool add')
    const descReceipt = lastJson(described.output)
    log('  回执：' + JSON.stringify(descReceipt && descReceipt.summary))
    ok(descReceipt && descReceipt.ok === true, 'describe 成功（真连上了 fixture 服务）')
    const revision = descReceipt && descReceipt.summary && descReceipt.summary.schemaRevision
    ok(/^[0-9a-f]{8}$/.test(String(revision || '')), 'describe 给出 schemaRevision', String(revision || ''))
    const descFull = await readJsonFile(descReceipt && descReceipt.resultFile)
    ok(
      !!descFull && descFull.inputSchema && descFull.inputSchema.properties && descFull.inputSchema.properties.a,
      '结果文件里有完整 inputSchema（模型据此构造参数）'
    )

    log('--- 2. mcp call（正常）---')
    const wroteAdd = await writeJson('add.json', {
      serverId: 'fixture',
      toolName: 'add',
      arguments: { a: 2, b: 3 },
      schemaRevision: revision
    })
    ok(wroteAdd, '写好请求文件（临时目录）')
    const added = await runCli(`yan mcp call --request-file "${tmpFile('add.json')}"`)
    const addReceipt = lastJson(added.output)
    log('  回执：' + JSON.stringify(addReceipt && addReceipt.summary))
    if (!addReceipt || addReceipt.ok !== true) {
      log('  DEBUG add raw: ' + String(added.output).slice(0, 400).replace(/\s+/g, ' '))
      log('  DEBUG add path: ' + tmpFile('add.json'))
    }
    ok(addReceipt && addReceipt.ok === true, 'call 成功')
    ok(addReceipt && addReceipt.summary && addReceipt.summary.toolError === false, '正常调用 toolError:false')
    const addFull = await readJsonFile(addReceipt && addReceipt.resultFile)
    ok(!!addFull && String(addFull.text) === '5', '结果文本是 5（服务真的算出来了）')

    log('--- 3. 工具级失败 ---')
    await writeJson('fail.json', { serverId: 'fixture', toolName: 'fail', arguments: {} })
    const failed = await runCli(`yan mcp call --request-file "${tmpFile('fail.json')}"`)
    const failReceipt = lastJson(failed.output)
    ok(failed.exitCode === 0 && failReceipt && failReceipt.ok === true, '工具自己失败时命令仍然「成功执行」（不是 CLI 崩溃）')
    ok(failReceipt && failReceipt.summary && failReceipt.summary.toolError === true, '回执用 toolError:true 表达工具失败')
    ok(!looksLikeStack(failed.output), '工具失败不吐堆栈')

    log('--- 4. 可重试错误 ---')
    await writeJson('badargs.json', { serverId: 'fixture', toolName: 'add', arguments: { a: 2 } })
    const badArgs = await runCli(`yan mcp call --request-file "${tmpFile('badargs.json')}"`)
    const badArgsReceipt = lastJson(badArgs.output)
    ok(/invalid_arguments/.test(String(badArgsReceipt && badArgsReceipt.code)), '漏必填参数回 invalid_arguments')

    await writeJson('stale.json', {
      serverId: 'fixture',
      toolName: 'add',
      arguments: { a: 1, b: 1 },
      schemaRevision: 'deadbeef'
    })
    const stale = await runCli(`yan mcp call --request-file "${tmpFile('stale.json')}"`)
    const staleReceipt = lastJson(stale.output)
    ok(/schema-changed/.test(String(staleReceipt && staleReceipt.code)), 'revision 过期回 schema-changed（可重试）')
    ok(!looksLikeStack(stale.output), 'schema-changed 不吐堆栈')

    const noTool = await runCli('yan mcp describe --server fixture --tool nope')
    const noToolReceipt = lastJson(noTool.output)
    ok(/tool_not_found/.test(String(noToolReceipt && noToolReceipt.code)), '不存在的工具回 tool_not_found')

    log('--- 5. 大结果 ---')
    await writeJson('big.json', { serverId: 'fixture', toolName: 'big', arguments: { bytes: 100000 } })
    const big = await runCli(`yan mcp call --request-file "${tmpFile('big.json')}"`)
    const bigReceipt = lastJson(big.output)
    ok(
      bigReceipt && bigReceipt.summary && bigReceipt.summary.resultFile && bigReceipt.summary.bytes >= 100000,
      '大结果落盘且回执里给出 resultFile 与字节数',
      String(bigReceipt && bigReceipt.summary && bigReceipt.summary.bytes)
    )

    const unknown = await runCli('yan mcp describe --server nope --tool add')
    const unknownReceipt = lastJson(unknown.output)
    ok(/mcp_unavailable/.test(String(unknownReceipt && unknownReceipt.code)), '未登记的服务回 mcp_unavailable')
    ok(!looksLikeStack(unknown.output), '未登记服务不吐堆栈')
  } catch (error) {
    log('探针异常：' + String((error && error.stack) || error))
    ok(false, '探针本身没抛异常')
  }

  return out.join('\n')
})()
