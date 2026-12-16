// xterm WebGL 渲染器的 customGlyphs 把方块字符（▛▜▙▟ 等）拆成几个矩形分别 fillRect，坐标是格宽、格高的 1/8。
// 格宽是奇数设备像素时（如 150% 缩放下 11px），半格边落在 .5 上，两块各抗锯齿一半，叠在一起只有约 75% 覆盖，
// 字符中间出现一道浅色竖缝；格高为奇数时同理出现横缝。上游 main 截至 2026-11 仍是这样画。
// 这里在打包时把这处 fillRect 的四条边各自取整到设备像素：相邻两块共用的边取整结果相同，既不留缝也不重叠。

const BLOCK_FILL_RECT = /([\w$]+)\.fillRect\(([\w$]+)\+([\w$]+)\.x\*([\w$]+),([\w$]+)\+\3\.y\*([\w$]+),\3\.w\*\4,\3\.h\*\6\)/g

export function snapBlockGlyphRects(code) {
  let count = 0
  const next = code.replace(BLOCK_FILL_RECT, (_whole, ctx, x, box, xUnit, y, yUnit) => {
    count++
    const left = `Math.round(${x}+${box}.x*${xUnit})`
    const top = `Math.round(${y}+${box}.y*${yUnit})`
    const right = `Math.round(${x}+(${box}.x+${box}.w)*${xUnit})`
    const bottom = `Math.round(${y}+(${box}.y+${box}.h)*${yUnit})`
    return `${ctx}.fillRect(${left},${top},${right}-${left},${bottom}-${top})`
  })
  return { code: next, count }
}

const ADDON_FILE = /\/node_modules\/@xterm\/addon-webgl\/lib\/addon-webgl\.m?js$/

export function xtermBlockGlyphs() {
  return {
    name: 'xterm-block-glyphs',
    enforce: 'pre',
    transform(code, id) {
      if (!ADDON_FILE.test(id.replaceAll('\\', '/').split('?')[0])) return undefined
      const { code: next, count } = snapBlockGlyphRects(code)
      if (count !== 1) throw new Error(`xterm 方块字符取整补丁应命中 1 处，实际 ${count} 处；@xterm/addon-webgl 升级后请重新核对`)
      return { code: next, map: null }
    }
  }
}
