import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // home-running
  {
    const { hasOtherRunningSession } = await importTestBundle({ entryPoints: ['src/renderer/src/features/session/home-running.ts'] })
    const runner = { runId: 'other', cwd: 'E:\\Code\\App\\', running: true }
    const matches = (patch) => hasOtherRunningSession('e:/code/app', [{ ...runner, ...patch }], 'current')
    assert.equal(matches({}), true)
    for (const patch of [{ running: false }, { failed: true }, { runId: 'current' }, { cwd: 'E:/code/app-worktrees/a' }, { cwd: 'E:/code/app/src' }]) {
      assert.equal(matches(patch), false)
    }
    assert.equal(hasOtherRunningSession('', [runner]), false)
    ok(true, "home-running")
  }
  // home-texture-flow
  {
    const { buildHomeTextureField } = await compile('src/renderer/src/features/ambient/home-texture-flow.ts')
    const width = 11, height = 9
    const center = 4 * (4 * width + 5)
    const sample = (tone, alpha = () => 255) => {
        const rgba = new Uint8ClampedArray(width * height * 4)
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const offset = 4 * (y * width + x)
            const t = tone(x, y)
            rgba.set([t, t, t, alpha(x, y)], offset)
          }
        }
        const field = buildHomeTextureField(rgba, width, height)
        return [...field.slice(center, center + 2)]
      }
    const [flatX, flatY] = sample(() => 140)
    ok(flatX === 128 && flatY === 128, '无纹理的区域不产生运动')
    const [verticalX, verticalY] = sample((x) => 35 + x * 18)
    ok(verticalX < 30 && verticalY === 128, '横向亮度梯度得到竖直纹理轴')
    const [horizontalX, horizontalY] = sample((_, y) => 35 + y * 18)
    ok(horizontalX > 225 && horizontalY === 128, '竖向亮度梯度得到水平纹理轴')
    const [diagX, diagY] = sample((x, y) => 25 + (x + y) * 12)
    const [reverseX, reverseY] = sample((x, y) => 230 - (x + y) * 12)
    ok(diagX === 128 && diagY < 30 && diagX === reverseX && diagY === reverseY, '斜纹方向正确，反转明暗不改变纹理轴')
    const [faintX, faintY] = sample((x) => 100 + x)
    ok(faintX > 120 && faintY === 128, '极弱纹理只产生极小位移')
    const [clearX, clearY] = sample((x) => 35 + x * 18, () => 0)
    ok(clearX === 128 && clearY === 128, '透明区域不产生方向')
    const [edgeX, edgeY] = sample((x) => x < 5 ? 0 : 255, (x) => x < 5 ? 0 : 255)
    ok(edgeX === 128 && edgeY === 128, '透明剪影边缘不会误判为纹理')
    const single = buildHomeTextureField(new Uint8ClampedArray([35, 35, 35, 255]), 1, 1)
    ok(single.join() === '128,128,0,255', '单像素图仍能编码成中性方向纹理')
  }
})
