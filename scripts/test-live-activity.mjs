import './lib/test-isolate.mjs'
import { importTestFile as compile } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

async function run() {
  await withTestDir('inkstone-live-activity-', async (dir) => {
    const shared = await compile('src/shared/live-activity.ts', join(dir, 'shared.mjs'))
    const copy = await compile('src/shared/status-copy.ts', join(dir, 'copy.mjs'))
    const px = await compile('src/shared/pixel-animations.ts', join(dir, 'px.mjs'))
    const snap = await compile('src/shared/pixel-snap.ts', join(dir, 'snap.mjs'))
    const m = await compile('src/renderer/src/features/session/live-activity.ts', join(dir, 'live.mjs'))

    // 动画
    const patterns = new Map()
    for (const [variant, def] of Object.entries(px.PIXEL_ANIMATIONS)) {
      assert.ok([3, 5].includes(def.rows.length), `${variant} 是 3×3 或 5×5`)
      for (const row of def.rows) assert.match(row, new RegExp(`^[.#0-9a-z]{${def.rows.length}}$`), `${variant} 每行 ${def.rows.length} 格：${row}`)
      const grid = px.pixelGrid(variant)
      assert.equal(grid.size, def.rows.length)
      assert.equal(grid.cells.length, grid.size * grid.size)
      const cells = grid.cells
      assert.ok(cells.some((cell) => cell.state !== 'off'), `${variant} 至少有一格可见`)
      for (const cell of cells) if (cell.state === 'anim') assert.match(cell.animation, /^ui-px-(blink|pulse|type|hold|erase|cursor) \d+ms ease-in-out \d+ms infinite$/)
      const key = JSON.stringify([def.rows, def.keyframe])
      assert.ok(!patterns.has(key), `${variant} 与 ${patterns.get(key)} 动画相同`)
      patterns.set(key, variant)
    }

    // 物理像素取整：格子与间距都是整数个物理像素，5×5 与 3×3 外框相差不超过 1 个物理像素
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      for (const scale of [1, 3]) {
        const { gap, cell5, cell3 } = snap.pixelSnap(dpr, scale)
        for (const n of [gap, cell5, cell3]) assert.ok(Number.isInteger(n) && n >= 1, `${dpr}x 下为整数物理像素`)
        assert.ok(Math.abs(cell5 * 5 + gap * 4 - (cell3 * 3 + gap * 2)) <= 1, `${dpr}x 两种网格外框等大`)
        const vars = snap.pixelSnapVars(dpr, scale)
        assert.ok(Math.abs(parseFloat(vars['--px-cell-5']) * dpr - cell5) < 1e-9, '换回 CSS 像素后正好落在物理像素上')
      }
    }

    // 文案库
    const groups = Object.keys(copy.STATUS_COPY)
    assert.equal(groups.length, 31, '31 组文案')
    for (const group of groups) assert.ok(px.PIXEL_ANIMATIONS[px.GROUP_ANIMATION[group]], `${group} 有对应动画`)
    for (const group of groups) {
      const rows = copy.STATUS_COPY[group]
      assert.equal(rows.length, 12, `${group} 每组 12 条`)
      for (const [zh, en] of rows) {
        assert.ok(zh && en, `${group} 中英齐全`)
        assert.deepEqual([...zh.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort(), [...en.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort(), `${group} 中英变量一致：${zh}`)
      }
      assert.ok(copy.copyEligible(group, 0, { n: 1, m: 3 }), `${group} 首条无需额外变量即可显示（读屏用）`)
    }

    // 变量：只有有值时才抽到带变量的条目
    for (let i = 0; i < 200; i += 1) {
      const index = copy.pickCopy('read', {})
      assert.ok(!copy.STATUS_COPY.read[index][0].includes('{'), '没有文件名时不抽带 {file} 的条目')
    }
    const withFile = new Set(Array.from({ length: 400 }, () => copy.pickCopy('read', { file: 'a.ts' })))
    assert.equal(withFile.size, 12, '有文件名时 12 条都可能出现')
    assert.equal(copy.renderCopy('read', 10, 'zh', { file: 'ipc.ts' }), '看看 ipc.ts…')
    assert.equal(copy.renderCopy('read', 10, 'en', { file: 'ipc.ts' }), 'Reading ipc.ts…')

    // 重试：倒计时与立即重试分开
    for (let i = 0; i < 100; i += 1) {
      assert.ok(copy.STATUS_COPY.retrying[copy.pickCopy('retrying', { n: 1, m: 3, s: 4 })][0].includes('{s}'), '有倒计时只用带 {s} 的条目')
      assert.ok(!copy.STATUS_COPY.retrying[copy.pickCopy('retrying', { n: 1, m: 3 })][0].includes('{s}'), '立即重试不用带 {s} 的条目')
    }

    // 去重：最近 3 条不重复
    let state = null
    const seen = []
    for (let i = 0; i < 60; i += 1) {
      state = copy.rotateCopy(state, { key: 'think', group: 'think', vars: {}, now: i * copy.STATUS_COPY_ROTATE_MS })
      seen.push(state.index)
    }
    for (let i = 3; i < seen.length; i += 1) assert.ok(!seen.slice(i - 3, i).includes(seen[i]), '最近 3 条内不重复')
    const held = copy.rotateCopy(state, { key: 'think', group: 'think', vars: {}, now: state.at + 1000 })
    assert.equal(held, state, '不到 3 秒不换')
    const switched = copy.rotateCopy(state, { key: 'read', group: 'read', vars: {}, now: state.at + 100 })
    assert.equal(switched.key, 'read', '状态变了立刻换组')

    // 识别
    const call = (name, status, args = {}) => ({ id: `${name}-${status}-${JSON.stringify(args)}`, name, status, args })
    assert.equal(m.liveActivity({ calls: [], thinking: false }), null, '无活动时回落到数量摘要')
    assert.equal(m.liveActivity({ calls: [], thinking: true }).group, 'think')
    assert.equal(m.liveActivity({ calls: [], thinking: false, replying: true }).group, 'reply')
    assert.equal(m.liveActivity({ calls: [call('memory', 'running', { action: 'write', title: '偏好' })], thinking: true }).group, 'memWrite', '运行中的工具优先于思考')
    assert.equal(m.liveActivity({ calls: [call('memory', 'running', { action: 'write', id: 'x' })], thinking: false }).group, 'memUpdate', 'write 带 id 是更新')
    assert.equal(m.liveActivity({ calls: [call('memory', 'running', { action: 'read', id: 'x' })], thinking: false }).group, 'memRead')
    assert.equal(m.liveActivity({ calls: [call('memory', 'running', { action: 'search', query: 'q' })], thinking: false }).group, 'memSearch')
    assert.equal(m.liveActivity({ calls: [call('memory', 'running', { action: 'forget' })], thinking: false }).group, 'memForget')
    assert.equal(m.liveActivity({ calls: [call('read', 'pending')], thinking: false }).group, 'pending', '参数生成中用通用准备文案')
    const read = m.liveActivity({ calls: [call('bash', 'ok'), call('read', 'running', { path: 'src/shared/ipc.ts' })], thinking: false })
    assert.equal(read.group, 'read')
    assert.equal(read.vars.file, 'ipc.ts', '文件名只取最后一段')
    assert.equal(m.liveActivity({ calls: [call('bash', 'ok')], thinking: false }), null, '已完成的工具不算当前活动')
    assert.equal(m.liveActivity({ calls: [call('codemode', 'running', { code: '1' })], thinking: false }).group, 'code')
    const mcp = m.liveActivity({ calls: [call('mcp__github__create_issue', 'running')], thinking: false })
    assert.equal(mcp.group, 'mcp')
    assert.equal(mcp.vars.server, 'github')
    assert.equal(mcp.vars.tool, 'create_issue')
    assert.equal(m.liveActivity({ calls: [call('bash', 'running', { command: 'yan browser run --code -' })], thinking: false }).group, 'browser')
    assert.equal(m.liveActivity({ calls: [call('bash', 'running', { command: 'yan image generate --request-file a.json' })], thinking: false }).group, 'image')
    const cmd = m.liveActivity({ calls: [call('bash', 'running', { command: 'npm run typecheck\necho done' })], thinking: false })
    assert.equal(cmd.group, 'command')
    assert.equal(cmd.vars.command, 'npm run typecheck', '命令只取首行')
    assert.equal(m.activityKey(m.liveActivity({ calls: [call('mcp__a__x', 'running')], thinking: false })) === m.activityKey(m.liveActivity({ calls: [call('mcp__a__y', 'running')], thinking: false })), false, '换了 MCP 工具算新状态')
  })
  console.log('live-activity: ok')
}

await run()
