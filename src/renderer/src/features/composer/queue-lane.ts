import { createContext } from 'react'

/** 输入框右侧留白里的排队栏；留白不够宽、分屏或设置成输入框上方时为 null，排队改贴在输入框上沿 */
export const QueueLaneContext = createContext<HTMLElement | null>(null)

/** 再窄就放不下送达时机和两个按钮 */
export const QUEUE_LANE_MIN = 144
