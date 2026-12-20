import type { StatusCopyGroup } from './status-copy'

// 点阵动画用逐行字符描述：3 行是 3×3（简单动画），5 行是 5×5（需要画图形的），两种外框等大。
//   '.' 熄灭不动   '#' 常亮   0–9 / a–z 动画相位（第 n 格在 n × step 毫秒后开始本轮）
// 每格每个周期只亮一次，所以「移动的图形」写成沿移动方向递增的相位即可。
type Keyframe = 'blink' | 'pulse' | 'type' | 'hold' | 'erase' | 'cursor'

interface PixelAnimation {
  rows: readonly string[]
  keyframe: Keyframe
  period: number
  step: number
}

export const PIXEL_ANIMATIONS = {
  // —— 3×3 简单动画 ——
  // 通用：外圈顺时针
  orbit: { rows: ['012', '7.3', '654'], keyframe: 'blink', period: 950, step: 110 },
  // 思考：中心向外漾开
  think: { rows: ['212', '101', '212'], keyframe: 'pulse', period: 1500, step: 200 },
  // 重试：外圈逆时针
  retry: { rows: ['076', '1.5', '234'], keyframe: 'blink', period: 800, step: 100 },
  // 压缩：上下两行向中间收拢
  compact: { rows: ['000', '111', '000'], keyframe: 'blink', period: 1300, step: 250 },
  // 等你处理：暂停符号呼吸
  waiting: { rows: ['0.0', '0.0', '0.0'], keyframe: 'cursor', period: 1600, step: 0 },
  // 停止：中间一格
  stop: { rows: ['...', '.#.', '...'], keyframe: 'blink', period: 1000, step: 0 },

  // —— 5×5 图形动画 ——
  // 等回复：提示符 >_ ，光标闪
  await: { rows: ['.....', '#....', '.#...', '#.000', '.....'], keyframe: 'cursor', period: 1000, step: 0 },
  // 准备工具参数：提示符后三个点依次出现
  pending: { rows: ['.....', '#....', '.#...', '#.012', '.....'], keyframe: 'hold', period: 1300, step: 220 },
  // 作答：逐格打出三行字
  reply: { rows: ['01234', '.....', '56789', '.....', 'abc..'], keyframe: 'type', period: 1900, step: 90 },
  // 读文件：一段文字，高亮自上而下逐行扫过
  read: { rows: ['00000', '1111.', '22222', '333..', '4444.'], keyframe: 'blink', period: 1500, step: 200 },
  // 运行命令：箭头 > 从左向右推过去
  command: { rows: ['.....', '01234', '.0123', '01234', '.....'], keyframe: 'blink', period: 1100, step: 130 },
  // 运行脚本：< > 括号常亮，中间一竖自下而上写出
  code: { rows: ['.....', '.#2#.', '#.1.#', '.#0#.', '.....'], keyframe: 'hold', period: 1200, step: 200 },
  // 改文件：上下两行文字不动，竖光标从左向右移动
  edit: { rows: ['####.', '01234', '01234', '01234', '###..'], keyframe: 'blink', period: 1200, step: 160 },
  // 新建文件：中心常亮，十字向外长出
  create: { rows: ['..1..', '..0..', '10#01', '..0..', '..1..'], keyframe: 'hold', period: 1300, step: 200 },
  // 删除文件：三行字从末尾倒着擦掉
  delete: { rows: ['edcba', '.....', '98765', '.....', '43210'], keyframe: 'erase', period: 1900, step: 80 },
  // 搜代码：放大镜，镜片里斜着扫
  search: { rows: ['.##..', '#01#.', '#12#.', '.###.', '....#'], keyframe: 'blink', period: 1100, step: 180 },
  // 浏览目录：「圆点 + 横线」条目一条条列出
  list: { rows: ['0.000', '.....', '1.111', '.....', '2.22.'], keyframe: 'hold', period: 1500, step: 250 },
  // 联网搜索：地球外圈常亮，经线转动
  web: { rows: ['.###.', '#012#', '#012#', '#012#', '.###.'], keyframe: 'blink', period: 1200, step: 200 },
  // 读网页：向下的箭头落进托盘
  fetch: { rows: ['..0..', '..1..', '.222.', '#.3.#', '#####'], keyframe: 'blink', period: 1200, step: 150 },
  // 子 Agent：中心常亮，分身依次出现在四角
  agent: { rows: ['00.11', '00.11', '..#..', '33.22', '33.22'], keyframe: 'blink', period: 1600, step: 400 },
  // 更新待办：一笔画出勾
  todo: { rows: ['.....', '....4', '...3.', '0.2..', '.1...'], keyframe: 'hold', period: 1500, step: 130 },
  // 提问：一笔写出问号，最后点上
  question: { rows: ['.123.', '0...4', '..65.', '.....', '..7..'], keyframe: 'hold', period: 1700, step: 110 },
  // MCP：左边插座常亮，右边插头插进来
  mcp: { rows: ['.....', '##.10', '##...', '##.10', '.....'], keyframe: 'blink', period: 1000, step: 160 },
  // 操作浏览器：标题栏常亮，指针斜着滑向目标
  browser: { rows: ['#####', '0....', '.1...', '..2..', '...3.'], keyframe: 'hold', period: 1400, step: 180 },
  // 生成图片：太阳与山自上而下显影
  image: { rows: ['...00', '...00', '.1...', '222..', '33333'], keyframe: 'hold', period: 1700, step: 220 },
  // 记忆都发生在底部的「墨池」里：翻阅 = 池里一格来回找
  memSearch: { rows: ['.....', '.....', '.....', '#012#', '#####'], keyframe: 'blink', period: 1100, step: 160 },
  // 读取记忆：一格从池里升起
  memRead: { rows: ['..2..', '..1..', '..0..', '#...#', '#####'], keyframe: 'blink', period: 1100, step: 160 },
  // 记入记忆：一格从上方落进池里，池面亮起
  memWrite: { rows: ['..0..', '..1..', '..2..', '#333#', '#####'], keyframe: 'blink', period: 1200, step: 150 },
  // 更新记忆：池面逐格擦掉再写上
  memUpdate: { rows: ['.....', '.....', '.....', '#012#', '#####'], keyframe: 'erase', period: 1400, step: 160 },
  // 移除记忆：池里一格翻过池壁飘走
  memForget: { rows: ['....3', '....2', '...1.', '#..0#', '#####'], keyframe: 'blink', period: 1200, step: 160 }
} as const satisfies Record<string, PixelAnimation>

export type PixelVariant = keyof typeof PIXEL_ANIMATIONS

export const GROUP_ANIMATION: Readonly<Record<StatusCopyGroup, PixelVariant>> = {
  pending: 'pending',
  awaitReply: 'await',
  think: 'think',
  reply: 'reply',
  work: 'orbit',
  command: 'command',
  code: 'code',
  read: 'read',
  edit: 'edit',
  create: 'create',
  delete: 'delete',
  search: 'search',
  list: 'list',
  web: 'web',
  fetch: 'fetch',
  agent: 'agent',
  todo: 'todo',
  question: 'question',
  mcp: 'mcp',
  browser: 'browser',
  image: 'image',
  other: 'orbit',
  memSearch: 'memSearch',
  memRead: 'memRead',
  memWrite: 'memWrite',
  memUpdate: 'memUpdate',
  memForget: 'memForget',
  waiting: 'waiting',
  retrying: 'retry',
  compacting: 'compact',
  stopping: 'stop'
}

export interface PixelCell {
  state: 'anim' | 'on' | 'off'
  animation?: string
}

export function pixelGrid(variant: PixelVariant): { size: number; cells: PixelCell[] } {
  const { rows, keyframe, period, step } = PIXEL_ANIMATIONS[variant] as PixelAnimation
  const cells = [...rows.join('')].map((char): PixelCell => {
    if (char === '.') return { state: 'off' }
    if (char === '#') return { state: 'on' }
    return { state: 'anim', animation: `ui-px-${keyframe} ${period}ms ease-in-out ${parseInt(char, 36) * step}ms infinite` }
  })
  return { size: rows.length, cells }
}
