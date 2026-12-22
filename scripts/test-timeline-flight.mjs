#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = await mkdtemp(join(tmpdir(), 'yan-timeline-flight-'))
const outfile = join(dir, 'timeline-flight.mjs')
await build({ entryPoints: [join(ROOT, 'src/renderer/src/features/session/timeline-flight.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error' })
const { planFlight, flightTravel, flightPhase, landingIndices, ghostRuns, FLIGHT_INSET_PX } = await import(pathToFileURL(outfile).href)

let pass = 0
function check(label, fn) {
  fn()
  pass += 1
  process.stdout.write(`  ✓ ${label}\n`)
}

const VIEW = 900

try {
  check('落点留白是 24px', () => assert.equal(FLIGHT_INSET_PX, 24))

  check('远跳巡航不再跳过：穿越段每帧都有内容可画', () => {
    const plan = planFlight(VIEW * 40, VIEW)
    const cruiseAt = plan.leadMs + 10
    assert.equal(flightPhase(plan, cruiseAt), 'cruise')
    const before = flightTravel(plan, cruiseAt, VIEW * 40)
    const after = flightTravel(plan, cruiseAt + 16, VIEW * 40)
    assert.ok(after > before)
  })

  // 每行都按同一个估算高度占位，文字高度各不相同，0 表示没有文字的回合
  const even = (count, size) => ({ count, findIndex: (offset) => Math.min(count - 1, Math.floor(offset / size)), offset: (index) => index * size, size: () => size })
  const total = (run, heights) => run.rows.reduce((sum, index) => sum + heights[index], 0)

  check('没有真实行时残影从首行往下铺满视口，短消息和没有文字的回合不留空', () => {
    const heights = [300, 34, 0, 34, 200, 0, 0, 34, 34, 400, 300, 300]
    const [run, ...rest] = ghostRuns(even(12, 240), 240, 600, () => false, (index) => heights[index])
    assert.equal(rest.length, 0)
    assert.equal(run.align, 'start')
    assert.deepEqual(run.rows, [1, 3, 4, 7, 8, 9])
    assert.ok(run.at <= 0 && run.at + total(run, heights) >= 600)
  })

  check('首行按滚过的比例起排，不会露出顶部', () => {
    const [run] = ghostRuns(even(20, 240), 240 * 3 + 120, 500, () => false, () => 80)
    assert.equal(run.rows[0], 3)
    assert.equal(run.at, -40)
    assert.ok(run.at + run.rows.length * 80 >= 500)
  })

  check('列表末尾剩下的文字不够一屏时，改为贴底往上铺', () => {
    const [run] = ghostRuns(even(20, 240), 240 * 18, 480, () => false, () => 34)
    assert.deepEqual([run.align, run.at, run.rows[0]], ['end', 480, 19])
    assert.ok(run.rows.length * 34 >= 480)
  })

  check('有真实行时残影贴着它的上下边缘排，不与它重叠', () => {
    const real = new Set([14, 15])
    const runs = ghostRuns(even(30, 100), 1200, 600, (index) => real.has(index), () => 40)
    assert.deepEqual(runs.map((run) => [run.align, run.at, run.rows[0]]), [['end', 200, 13], ['start', 400, 16]])
    assert.ok(runs[0].rows.length * 40 >= 200 && runs[1].rows.length * 40 >= 200)
    assert.equal(runs[1].height, 200)
    assert.ok(runs.every((run) => run.rows.every((index) => !real.has(index))))
  })

  check('两段真实行之间只排中间那几行，高度止于下一段', () => {
    const real = new Set([2, 5])
    const runs = ghostRuns(even(20, 100), 200, 400, (index) => real.has(index), () => 60)
    assert.deepEqual(runs, [{ align: 'start', at: 100, height: 200, rows: [3, 4] }])
  })

  check('视口已被真实行占满或没有内容时不画残影', () => {
    assert.deepEqual(ghostRuns(even(20, 100), 200, 400, () => true, () => 60), [])
    assert.deepEqual(ghostRuns(even(20, 100), 0, 0, () => false, () => 60), [])
    assert.deepEqual(ghostRuns(even(0, 100), 0, 400, () => false, () => 60), [])
    assert.deepEqual(ghostRuns(even(20, 100), 0, 400, () => false, () => 0), [])
  })

  check('残影行数有上限，极小行也不会无限铺', () => {
    assert.equal(ghostRuns(even(10_000, 1), 0, 5000, () => false, () => 1)[0].rows.length, 64)
  })

  check('零距离不动', () => {
    const plan = planFlight(0, VIEW)
    assert.equal(plan.duration, 0)
    assert.equal(flightTravel(plan, 0, 0), 0)
  })

  check('近跳走单段缓入缓出，时长 200 到 420ms', () => {
    for (const distance of [40, 300, 900, 1200]) {
      const plan = planFlight(distance, VIEW)
      assert.equal(plan.far, false, `distance ${distance}`)
      assert.ok(plan.duration >= 200 && plan.duration <= 420, `duration ${plan.duration}`)
    }
  })

  check('远跳三段，总时长有上限，与距离无关地封顶', () => {
    const durations = [2000, 20_000, 300_000, 3_000_000].map((distance) => planFlight(distance, VIEW))
    for (const plan of durations) {
      assert.equal(plan.far, true)
      assert.ok(plan.duration <= 520, `duration ${plan.duration}`)
      assert.equal(plan.leadMs + plan.cruiseMs + plan.landMs, plan.duration)
    }
    assert.ok(durations[0].duration <= durations[1].duration)
    assert.equal(durations[2].duration, durations[3].duration)
  })

  check('位移从 0 单调走到终点，不回退', () => {
    for (const distance of [120, 1300, 2000, 9000, 300_000]) {
      const plan = planFlight(distance, VIEW)
      let previous = 0
      for (let elapsed = 0; elapsed <= plan.duration + 20; elapsed += 4) {
        const travel = flightTravel(plan, elapsed, distance)
        assert.ok(travel >= previous - 1e-6, `distance ${distance} elapsed ${elapsed}: ${travel} < ${previous}`)
        assert.ok(travel <= distance + 1e-6)
        previous = travel
      }
      assert.equal(flightTravel(plan, 0, distance), 0)
      assert.equal(flightTravel(plan, plan.duration, distance), distance)
    }
  })

  check('远跳的起步和落地都在可读的速度内', () => {
    const distance = 300_000
    const plan = planFlight(distance, VIEW)
    const leadEnd = flightTravel(plan, plan.leadMs, distance)
    assert.ok(Math.abs(leadEnd - VIEW * 0.35) < 1, `lead ${leadEnd}`)
    const landStart = flightTravel(plan, plan.leadMs + plan.cruiseMs, distance)
    assert.ok(Math.abs(distance - landStart - VIEW * 0.6) < 1, `land ${distance - landStart}`)
    const frame = 1000 / 60
    const firstLandingStep = flightTravel(plan, plan.leadMs + plan.cruiseMs + frame, distance) - landStart
    assert.ok(firstLandingStep < VIEW * 0.12, `first landing step ${firstLandingStep}`)
    const lastStep = distance - flightTravel(plan, plan.duration - frame, distance)
    assert.ok(lastStep < 1, `last step ${lastStep}`)
  })

  check('段与段之间位置连续', () => {
    const distance = 50_000
    const plan = planFlight(distance, VIEW)
    for (const boundary of [plan.leadMs, plan.leadMs + plan.cruiseMs]) {
      const before = flightTravel(plan, boundary - 0.001, distance)
      const after = flightTravel(plan, boundary + 0.001, distance)
      assert.ok(Math.abs(after - before) < 1, `boundary ${boundary}: ${before} -> ${after}`)
    }
  })

  check('终点途中变化时仍收敛到新终点', () => {
    const plan = planFlight(40_000, VIEW)
    assert.equal(flightTravel(plan, plan.duration, 43_000), 43_000)
    const late = flightTravel(plan, plan.duration - 30, 43_000)
    assert.ok(late > 43_000 - VIEW * 0.6 && late < 43_000)
  })

  check('阶段划分', () => {
    const plan = planFlight(100_000, VIEW)
    assert.equal(flightPhase(plan, 0), 'lead')
    assert.equal(flightPhase(plan, plan.leadMs + 1), 'cruise')
    assert.equal(flightPhase(plan, plan.leadMs + plan.cruiseMs + 1), 'land')
    assert.equal(flightPhase(plan, plan.duration), 'done')
    assert.equal(flightPhase(planFlight(300, VIEW), 10), 'land')
  })

  check('预挂载行优先保目标与其后一行，数量有上限', () => {
    assert.deepEqual(landingIndices(10, [], 100), [9, 10, 11, 12])
    assert.deepEqual(landingIndices(0, [], 3), [0, 1, 2])
    assert.deepEqual(landingIndices(99, [97, 98], 100), [97, 98, 99])
    const many = landingIndices(50, Array.from({ length: 40 }, (_, i) => 30 + i), 100)
    assert.equal(many.length, 12)
    assert.ok(many.includes(50) && many.includes(51) && many.includes(49))
  })

  process.stdout.write(`timeline-flight: ${pass} 项通过\n`)
} finally {
  await rm(dir, { recursive: true, force: true })
}
