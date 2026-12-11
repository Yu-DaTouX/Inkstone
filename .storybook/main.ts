import type { StorybookConfig } from '@storybook/react-vite'
import tailwindcss from '@tailwindcss/vite'
import { ensureTokensCss } from '../scripts/design/build-tokens.mjs'

ensureTokensCss()

const config: StorybookConfig = {
  stories: ['../src/renderer/src/**/*.stories.@(ts|tsx)'],
  addons: ['@storybook/addon-a11y'],
  core: { disableTelemetry: true },
  framework: { name: '@storybook/react-vite', options: {} },
  // ui/* 的开关、勾选框等已改用 coss 组件，需要 Tailwind 处理 ui-coss/coss.css
  viteFinal: async (vite) => ({ ...vite, plugins: [...(vite.plugins ?? []), tailwindcss()] }),
  core: { disableTelemetry: true }
}

export default config
