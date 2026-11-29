import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const here = resolve(root, 'debug/remote-ui')
const entryId = '/@remote-ui-entry'

const remoteEntry = {
  name: 'remote-ui-entry',
  resolveId(id) {
    if (id === entryId) return '\0remote-ui-entry.ts'
  },
  load(id) {
    if (id !== '\0remote-ui-entry.ts') return
    const path = (file) => JSON.stringify(resolve(root, file).replaceAll('\\', '/'))
    return `import ${path('src/preload/index.ts')}\nawait import(${path('src/renderer/src/main.tsx')})\n`
  },
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html.replace('<script type="module" src="/src/main.tsx"></script>', `<script type="module" src="${entryId}"></script>`)
  }
}

export default defineConfig({
  root: resolve(root, 'src/renderer'),
  base: './',
  define: {
    __YAN_BUILD__: JSON.stringify({ version: 'remote-ui-poc', buildTime: new Date().toISOString(), buildHash: '', repositoryUrl: '' }),
    'process.argv': '[]',
    'process.env.YAN_PROBE': 'undefined'
  },
  resolve: {
    alias: {
      '@': resolve(root, 'src/renderer/src'),
      electron: resolve(here, 'electron-shim.ts')
    }
  },
  build: {
    outDir: resolve(root, 'out/remote-ui'),
    emptyOutDir: true,
    rollupOptions: { input: { index: resolve(root, 'src/renderer/index.html') } }
  },
  optimizeDeps: { exclude: ['virtua'] },
  plugins: [react(), remoteEntry]
})
