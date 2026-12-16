import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { ensureTokensCss } from './scripts/design/build-tokens.mjs'
import { woff2OnlyFonts } from './scripts/design/woff2-only-fonts.mjs'

ensureTokensCss()

export default defineConfig({
  root: resolve('src/web-remote'),
  base: './',
  plugins: [react(), tailwindcss(), woff2OnlyFonts()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@design': resolve('src/renderer/src/design'),
      // 和桌面端共用的组件层：coss 组件和图标。只许引用不碰 window.yan 的文件，见 scripts/check-arch-boundaries.mjs
      '@coss': resolve('src/renderer/src/ui-coss'),
      '@icons': resolve('src/renderer/src/ui/icons.tsx')
    }
  },
  build: {
    outDir: resolve('out/remote-web'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: resolve('src/web-remote/index.html')
    }
  }
})
