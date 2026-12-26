import { preloadable } from '../lib/preloadable'

const usagePage = preloadable<Record<string, never>>(() => import('../features/usage/UsagePage').then((m) => ({ default: m.UsagePage })))
const artifactLibraryPage = preloadable<Record<string, never>>(() => import('../features/artifacts/ArtifactLibraryPage').then((m) => ({ default: m.ArtifactLibraryPage })))
const marketPage = preloadable<Record<string, never>>(() => import('../features/market/MarketPage').then((m) => ({ default: m.MarketPage })))

export const UsagePage = usagePage.Component
export const ArtifactLibraryPage = artifactLibraryPage.Component
export const MarketPage = marketPage.Component
