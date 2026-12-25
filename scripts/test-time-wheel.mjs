import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const w = await importTestBundle({ entryPoints: ['src/renderer/src/ui/time-wheel-model.ts'] })
assert.equal(w.nearestTarget(23, 0, 24, true), 24, '23 到 0 向前一格')
assert.equal(w.nearestTarget(0, 59, 60, true), -1, '0 到 59 向后一格')
assert.equal(w.nearestTarget(1, 0, 2, false), 0, '不循环的列不跨首尾')
assert.equal(w.mod(-1, 24), 23)
assert.equal(w.flingTarget(9.4, 0, 24, true), 9, '停住松手只归位到最近一格')
assert.equal(w.flingTarget(9, 0.02, 24, true), 14)
assert.equal(w.flingTarget(9, 5, 24, true), 39, '再快也限制滑行距离')
assert.equal(w.flingTarget(0, -1, 2, false), 0)
const target = w.flingTarget(9, 0.02, 60, true)
const speed = (w.decay(9, target, 1, w.FLING_TAU) - 9) / 1
assert.ok(Math.abs(speed - 0.02) < 0.003, '松手瞬间速度连续')
assert.ok(Math.abs(w.decay(9, target, w.FLING_TAU * 10, w.FLING_TAU) - target) < 0.001)
assert.ok(w.resist(2, 2, false) < 1.5 && w.resist(30, 24, true) === 30)
assert.equal(w.gestureVelocity([{ at: 0, position: 0 }, { at: 40, position: 2 }], 40), 0.05)
assert.equal(w.gestureVelocity([{ at: 0, position: 0 }, { at: 40, position: 2 }], 400), 0, '停顿后松手没有惯性')
assert.deepEqual(w.typeDigit('', '1', 23), { buffer: '1', value: 1, full: false })
assert.deepEqual(w.typeDigit('1', '5', 23), { buffer: '15', value: 15, full: true })
assert.deepEqual(w.typeDigit('', '3', 23), { buffer: '3', value: 3, full: true })
assert.deepEqual(w.typeDigit('2', '7', 23), { buffer: '7', value: 7, full: true })
assert.deepEqual(w.typeDigit('0', '5', 59), { buffer: '05', value: 5, full: true })
assert.equal(w.formatClock(w.parseClock('09:05')), '09:05')
console.log('✓ 滚轮：循环取近、惯性与归位、边缘阻力、键入数字')
