import { pick } from '../../src/shared/ui-lang'
import { NativeModules } from 'react-native'
import type { RemoteImageInput } from '../../src/shared/remote-protocol'

export interface PhotoDraft extends RemoteImageInput { id: string; width: number; height: number }
export interface ReadMark { id: string; at: number }
const native = NativeModules.InkstoneMobileDevice as {
  info(): Promise<{ name: string; model: string }>
  pickImages(limit: number): Promise<PhotoDraft[] | null>
  readMarks(scope: string): Promise<string>
  writeMarks(scope: string, json: string): Promise<void>
} | undefined
// 原生模块缺席（如还没写 iOS 版）时：设备名和选图报错，已读记录和界面设置按空处理，不让整个界面崩
const missing = () => Promise.reject(new Error(pick('这台设备暂不支持该功能', 'Not supported on this device yet')))
export interface UiPrefs { leftHanded?: boolean; lang?: 'system' | 'zh-CN' | 'en-US'; updatePrompted?: string }
export const deviceInfo = () => native ? native.info() : missing() as Promise<{ name: string; model: string }>
export async function readUiPrefs(): Promise<UiPrefs> {
  try { return JSON.parse(await native?.readMarks('ui:prefs') ?? '{}') as UiPrefs } catch { return {} }
}
export async function writeUiPrefs(patch: UiPrefs): Promise<void> {
  await native?.writeMarks('ui:prefs', JSON.stringify({ ...(await readUiPrefs()), ...patch }))
}
export const pickImages = (limit: number) => native ? native.pickImages(limit) : missing() as Promise<PhotoDraft[] | null>
export async function readMarks(scope: string): Promise<Record<string, ReadMark>> {
  try { return JSON.parse(await native?.readMarks(scope) ?? '{}') as Record<string, ReadMark> } catch { return {} }
}
export async function writeMarks(scope: string, marks: Record<string, ReadMark>): Promise<void> {
  await native?.writeMarks(scope, JSON.stringify(Object.fromEntries(Object.entries(marks).sort((a, b) => b[1].at - a[1].at).slice(0, 500))))
}
