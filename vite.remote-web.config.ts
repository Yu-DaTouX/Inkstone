import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { ensureTokensCss } from './scripts/design/build-tokens.mjs'
import { woff2OnlyFonts } from './scripts/design/woff2-only-fonts.mjs'

ensureTokensCss()

export default defineConfig({
  root: resolve('src/web-remote'),
  base: './',
  plugins: [react(), woff2OnlyFonts()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@design': resolve('src/renderer/src/design')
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
