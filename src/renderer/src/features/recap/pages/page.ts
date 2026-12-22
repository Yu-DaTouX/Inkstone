import type { RecapData } from '../recap-data'
import type { RecapText } from '../recap-text'

export interface PageProps {
  data: RecapData
  lang: string
  text: RecapText
  /** 正在被下一页盖住 */
  frozen: boolean
}

export const readFamily = (): string => getComputedStyle(document.documentElement).getPropertyValue('--font-read')
