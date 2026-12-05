import { preloadable } from '../lib/preloadable'

const usagePage = preloadable<Record<string, never>>(() => import('../features/usage/UsagePage').then((m) => ({ default: m.UsagePage })))
const artifactLibraryPage = preloadable<Record<string, never>>(() => import('../features/artifacts/ArtifactLibraryPage').then((m) => ({ default: m.ArtifactLibraryPage })))

export const UsagePage = usagePage.Component
export const ArtifactLibraryPage = artifactLibraryPage.Component

// 避免在启动空闲期预加载用量/预览/终端并凭空拉起 usage-stats-worker（~58 MB），改为打开时按需加载
export function scheduleIdlePreloads(): () => void {
  return () => {}
}
