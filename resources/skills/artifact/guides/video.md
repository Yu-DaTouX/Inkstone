# 视频合成协议（HTML Timeline）

HTML 视频合成沿用 hyperframes（Apache-2.0，heygen-com/hyperframes）的标记与控制器约定，砚的画布时间轴、预览采样与 MP4 导出均读取这套接口。

## 合成标记

| 属性 | 位置 | 含义 |
| --- | --- | --- |
| `data-composition-id` | 根元素 `#stage` | 合成 ID，同时作为 `window.__timelines` 的键；画布据此识别为视频合成 |
| `data-width` / `data-height` | 根元素 | 逻辑画幅（如 `1920` × `1080` 或 `1080` × `1920`） |
| `data-duration` | 根元素 | 总时长（秒，支持小数） |
| `data-start` / `data-duration` | 片段元素 | 片段入场秒与持续秒（从 0 起的绝对时间） |
| `data-track-index` | 片段元素 | 轨道号，供画布时间轴分行显示 |

- 片段活跃区间为 `[data-start, data-start + data-duration)`，叠放顺序由 CSS `z-index` 决定。
- 根元素铺满视口（避免用 `vh` 换算尺寸）。

## `window.__timelines` 控制器接口

页面加载后动画处于暂停态，由挂在 `window.__timelines[<composition-id>]` 上的控制器驱动：

| 方法 | 语义 |
| --- | --- |
| `duration()` | 返回总时长（秒） |
| `seek(t)` | 跳到第 `t` 秒并同步更新该帧画面；同一 `t` 须具备确定性（导出 MP4 逐帧调用此方法） |
| `play()` | 从当前时间开始播放 |
| `pause()` | 暂停播放 |
| `paused()` | 返回是否处于暂停态 |

- 确定性要求：帧内容仅由 `t` 决定，不依赖 `Date.now()`、`setTimeout` / `setInterval` 或自由推进的 `requestAnimationFrame`；需要随机数时使用种子伪随机。
- 导出结尾帧会取 `duration - 0.001`，`seek(t)` 需将 `t` 夹在 `[0, total - 0.001]` 内，避免末帧越界空白。
- 包含 `<audio>` / `<video>` 时在 `seek(t)` 中设置 `currentTime = t - data-start`（不加 `autoplay`）。导出 MP4 当前仅录画面、不混音。

## 最小 WAAPI 模板

```html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>视频合成</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  #stage { position: relative; width: 100%; height: 100%; overflow: hidden; background: #101014; color: #f4f1ea; font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .clip { position: absolute; inset: 0; opacity: 0; display: grid; place-items: center; }
</style>
</head>
<body>
  <div id="stage" data-composition-id="demo" data-width="1920" data-height="1080" data-duration="6">
    <section class="clip" data-start="0" data-duration="2.4" data-track-index="1">
      <h2 id="line1">第一镜</h2>
    </section>
    <section class="clip" data-start="2.4" data-duration="3.6" data-track-index="1">
      <h2 id="line2">第二镜</h2>
    </section>
  </div>
<script>
window.__timelines = window.__timelines || {};
(() => {
  const stage = document.getElementById('stage')
  const total = Number(stage.dataset.duration)
  const anims = []
  const anim = (el, frames, options, fill = 'both') => {
    const a = el.animate(frames, { fill, easing: 'linear', ...options })
    a.pause()
    anims.push(a)
    return a
  }
  stage.querySelectorAll('[data-start]').forEach((clip) => {
    const slot = { duration: Number(clip.dataset.duration) * 1000, delay: Number(clip.dataset.start) * 1000 }
    anim(clip, [{ opacity: 0, easing: 'steps(1, start)' }, { opacity: 1 }], slot, 'none')
  })
  anim(document.getElementById('line1'), [{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay: 120, easing: 'cubic-bezier(.2,.7,.2,1)' })
  anim(document.getElementById('line2'), [{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay: 2560, easing: 'cubic-bezier(.2,.7,.2,1)' })
  const seek = (t) => {
    const at = Math.min(Math.max(Number(t) || 0, 0), total - 0.001)
    anims.forEach((a) => { a.pause(); a.currentTime = at * 1000 })
  }
  window.__timelines['demo'] = {
    duration: () => total,
    seek,
    play: () => anims.forEach((a) => a.play()),
    pause: () => anims.forEach((a) => a.pause()),
    paused: () => !anims.some((a) => a.playState === 'running')
  }
  seek(0)
})()
</script>
</body>
</html>
```

## 离线沙箱与本地资源

- 预览与导出环境的 CSP 为 `default-src 'none'`，放行内联 `<script>` / `<style>` 与同目录本地素材（`.css .js .mjs .png .jpg .jpeg .gif .webp .avif .svg .ico .bmp .woff .woff2 .ttf .otf .mp3 .wav .ogg .mp4 .webm`，单文件 ≤ 8MB）；外部 URL 与 `fetch` 会被拦截。
- 挂到回复时仅复制 HTML 本身，不带同目录素材。

## 内置 three.js

在 `<head>` 中加入占位标签（不写 `src`、不用 `import`）：

```html
<script data-yan-lib="three"></script>
```

- 砚在预览、导出与挂载时替换为内置 three.js 0.186 经典脚本，挂载全局对象 `THREE`，额外附带 `THREE.TextGeometry`、`THREE.FontLoader`（含 `THREE.Font`）、`THREE.RoomEnvironment` 与内置西文字体 `THREE.fonts.helvetikerBold`。
- `WebGLRenderer` 须开启 `preserveDrawingBuffer: true`，否则逐帧截屏可能为空白。
- `seek(t)` 中按 `t` 同步更新场景并调用 `renderer.setSize(stage.clientWidth, stage.clientHeight, false)` 与 `renderer.render(scene, camera)`；不在 `seek` 外维持常驻 `requestAnimationFrame` 循环（仅在 `play()` 时运行）。

```html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>三维合成</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  #stage { position: relative; width: 100%; height: 100%; overflow: hidden; background: #0b0d12; color: #f4f1ea; }
  #gl { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .clip { position: absolute; left: 6%; bottom: 10%; opacity: 0; }
</style>
<script data-yan-lib="three"></script>
</head>
<body>
  <div id="stage" data-composition-id="demo3d" data-width="1920" data-height="1080" data-duration="6">
    <canvas id="gl"></canvas>
    <section class="clip" data-start="0" data-duration="6" data-track-index="1"><h2>3D</h2></section>
  </div>
<script>
window.__timelines = window.__timelines || {};
(() => {
  const stage = document.getElementById('stage')
  const total = Number(stage.dataset.duration)
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('gl'), antialias: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b0d12)
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new THREE.RoomEnvironment(), 0.04).texture
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100)
  const cube = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6), new THREE.MeshStandardMaterial({ color: 0xff5a36, metalness: 0.3, roughness: 0.35 }))
  scene.add(cube)
  const clips = [...stage.querySelectorAll('[data-start]')].map((el) => ({ el, start: Number(el.dataset.start), end: Number(el.dataset.start) + Number(el.dataset.duration) }))
  let now = 0
  const seek = (t) => {
    now = Math.min(Math.max(Number(t) || 0, 0), total - 0.001)
    renderer.setSize(stage.clientWidth, stage.clientHeight, false)
    camera.aspect = stage.clientWidth / stage.clientHeight
    camera.updateProjectionMatrix()
    clips.forEach((c) => { c.el.style.opacity = now >= c.start && now < c.end ? 1 : 0 })
    cube.rotation.set(now * 0.6, now * 1.1, 0)
    camera.position.set(0, 0.6, 6)
    camera.lookAt(0, 0, 0)
    renderer.render(scene, camera)
  }
  let raf = 0, playing = false, origin = 0
  const tick = (ms) => {
    if (!playing) return
    const t = (ms - origin) / 1000
    if (t >= total) { playing = false; seek(total); return }
    seek(t)
    raf = requestAnimationFrame(tick)
  }
  window.__timelines['demo3d'] = {
    duration: () => total,
    seek,
    play: () => { if (playing) return; playing = true; origin = performance.now() - now * 1000; raf = requestAnimationFrame(tick) },
    pause: () => { playing = false; cancelAnimationFrame(raf) },
    paused: () => !playing
  }
  window.addEventListener('resize', () => seek(now))
  seek(0)
})()
</script>
</body>
</html>
```

## 预览与导出工具

- **预览采样**：`yan artifact preview --path <文件> [--at 0,1.5,5.999]`
  - 默认取各片段中点与结尾帧（`duration - 0.001`），去重后超过 8 个时分散抽样至最多 8 格，不保证每镜都有；实际采样时刻以返回的 `samples` 为准，可用 `--at` 指定秒数（逗号分隔，同样最多 8 格）。
  - 返回 `sheet` 总览图、`samples` 单帧图、`overflow`（可见元素包围盒超出画框）、`consoleErrors` 与控制器就绪状态。
- **导出 MP4**：`yan artifact export-video --path <文件> [--out <out.mp4>] [--fps 30] [--scale 1]`
  - 逐帧 `seek` 并编码为 H.264 MP4（只录画面、不混音），默认输出到 HTML 同目录同名 `.mp4`。
  - FFmpeg 是外部前提，须已在 `PATH` 中或通过 `YAN_FFMPEG` 指定可执行文件；缺失时如实说明，不自行安装。
