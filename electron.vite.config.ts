import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { normalizeRepositoryUrl } from './src/shared/build-info'
import { buildArtifactThree } from './scripts/vendor-three.mjs'
import { ensureTokensCss } from './scripts/design/build-tokens.mjs'
import { woff2OnlyFonts } from './scripts/design/woff2-only-fonts.mjs'
import { xtermBlockGlyphs } from './scripts/xterm-block-glyphs.mjs'

ensureTokensCss()

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
  version?: string
  homepage?: string
  repository?: string | { url?: string }
}
let buildHash = ''
try {
  buildHash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
}
const buildInfo = {
  version: pkg.version ?? '',
  buildTime: new Date().toISOString(),
  buildHash,
  repositoryUrl: normalizeRepositoryUrl(
    typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url ?? pkg.homepage)
  )
}
const define = { __YAN_BUILD__: JSON.stringify(buildInfo) }

// virtua 在 ResizeObserver 回调里同步改行高和容器高度，流式输出时会触发「ResizeObserver loop」告警；
// 0.54 起上游只处理了回调里新增观察的情况。这里把尺寸变化合并到下一帧再交给 virtua。
const deferVirtuaMeasurements = {
  name: 'defer-virtua-measurements',
  transform(code: string, id: string) {
    if (!id.replaceAll('\\', '/').endsWith('/node_modules/virtua/lib/index.js')) return
    const original = /new o\.ResizeObserver\(t => \{\s*n = t, e\(t\), n = null;\s*\}\)/g
    if (code.match(original)?.length !== 1) throw new Error('virtua measurement patch no longer matches the installed version')
    return code.replace(original, 'yanDeferredResizeObserver(o, e)') + `
function yanDeferredResizeObserver(view, deliver) {
  const pending = new Map();
  let frame = 0;
  const observer = new view.ResizeObserver((entries) => {
    for (const entry of entries) pending.set(entry.target, entry);
    if (!frame) frame = view.requestAnimationFrame(() => {
      frame = 0;
      const batch = [...pending.values()];
      pending.clear();
      if (batch.length) deliver(batch);
    });
  });
  const unobserve = observer.unobserve.bind(observer);
  const disconnect = observer.disconnect.bind(observer);
  observer.unobserve = (target) => { pending.delete(target); unobserve(target); };
  observer.disconnect = () => { view.cancelAnimationFrame(frame); frame = 0; pending.clear(); disconnect(); };
  return observer;
}
`
  }
}

export default defineConfig({
  main: {
    define,
    plugins: [
      {
        name: 'artifact-three',
        async generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'artifact-libs/three.min.js', source: await buildArtifactThree() })
        }
      },
      externalizeDepsPlugin({
        exclude: [
          '@modelcontextprotocol/client',
          '@modelcontextprotocol/server',
          '@modelcontextprotocol/node',
          'linkedom',
          '@mozilla/readability',
          'node-html-markdown',
          'tar',
          'electron-updater',
          'proper-lockfile',
          'ws',
          '@sentry/electron'
        ]
      })
    ],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          protocol: resolve('src/main/protocol.ts'),
          sessions: resolve('src/main/sessions.ts'),
          'office-worker': resolve('src/main/office/worker.ts'),
          'file-search-worker': resolve('src/main/file-search-worker.ts'),
          'usage-stats-worker': resolve('src/main/usage-stats-worker.ts'),
          'session-index-worker': resolve('src/main/session-index-worker.ts'),
          'git-read-worker': resolve('src/main/git-read-worker.ts'),
          'web-content-worker': resolve('src/main/web-content-worker.ts'),
          'workflow-worker': resolve('src/main/workflows/worker.ts'),
          'zoom-math': resolve('src/main/zoom-math.ts')
        }
      }
    }
  },
  preload: {
    define,
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), 'remote-control': resolve('src/preload/remote-control.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    define,
    root: resolve('src/renderer'),
    resolve: {
      alias: { '@': resolve('src/renderer/src') }
    },
    build: {
      // electron-vite 6 给渲染层的默认值是不压缩
      minify: true,
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          'auxwin/quick-ask': resolve('src/renderer/auxwin/quick-ask.html')
        }
      }
    },
    optimizeDeps: { exclude: ['virtua', '@xterm/addon-webgl'] },
    plugins: [woff2OnlyFonts(), xtermBlockGlyphs(), react({ compiler: true }), tailwindcss(), deferVirtuaMeasurements]
  }
})
