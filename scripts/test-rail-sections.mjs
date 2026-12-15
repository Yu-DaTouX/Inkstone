import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runRailSectionsTests(ok, await compile('src/renderer/src/features/workbench/rail-sections.ts'))
  await runRailDropTests(ok, await compile('src/renderer/src/features/workbench/use-rail-reorder.ts'))
})

export async function runRailDropTests(ok, { railDropIndex }) {
  const stack = (heights, gap = 16) => {
    let top = 0
    return heights.map((height) => {
      const slot = { top, height }
      top += height + gap
      return slot
    })
  }
  // 环境、会话统计、上下文、本会话改动、用量、MCP：用量比末尾的 MCP 高得多。
  const rail = stack([40, 500, 40, 200, 250, 40])
  const usage = 4
  const last = rail.length - 1
  const toBottom = rail[last].top + rail[last].height - rail[usage].top - rail[usage].height
  ok(railDropIndex(rail, usage, toBottom) === last, '比末项高的卡拖到底能放到最后')
  ok(railDropIndex(rail, usage, toBottom - 1) === usage, '还没到底时不越过末项')
  const toTop = rail[0].top - rail[usage].top
  ok(railDropIndex(rail, usage, toTop) === 0, '比首项高的卡拖到顶能放到最前')
  ok(railDropIndex(rail, 1, rail[0].top - rail[1].top) === 0, '会话统计拖到顶能放到最前')

  const even = stack([60, 60, 60, 60])
  ok(railDropIndex(even, 1, 0) === 1, '等高卡不动时原位')
  ok(railDropIndex(even, 1, 75) === 1, '等高卡没过下一项中心时不换位')
  ok(railDropIndex(even, 1, 77) === 2, '等高卡过下一项中心时换位')
  ok(railDropIndex(even, 1, -77) === 0, '等高卡向上过上一项中心时换位')
  const small = stack([200, 40, 200])
  ok(railDropIndex(small, 1, 135) === 1 && railDropIndex(small, 1, 137) === 2, '矮卡仍按中心判断')
}

export async function runRailSectionsTests(ok, rail) {
  const {
    RAIL_SECTION_IDS,
    resolveRailOrder,
    moveRailSection,
    isRailSectionOpen,
    isRailSectionHidden,
    railSectionsAreDefault,
    withRailSectionOpen,
    parseRailSections,
    canHideRailSection
  } = rail
  const base = { order: [], hidden: [], foldsBySession: {} }

  ok(resolveRailOrder([]).join() === RAIL_SECTION_IDS.join(), '没有保存顺序时使用默认顺序')
  const partial = resolveRailOrder(['changes', 'environment'])
  ok(partial.length === RAIL_SECTION_IDS.length, '保存顺序缺分区时补齐')
  ok(partial.indexOf('changes') < partial.indexOf('environment'), '保留用户保存的相对顺序')
  ok(partial.indexOf('backgroundTasks') > partial.indexOf('environment'), '缺失分区插回默认位置附近')
  ok(resolveRailOrder(['bogus', 'context', 'context']).filter((id) => id === 'context').length === 1, '去重并丢弃未知分区')

  const moved = moveRailSection(RAIL_SECTION_IDS, 'changes', 'environment', 'before')
  ok(moved[0] === 'changes' && moved.length === RAIL_SECTION_IDS.length, '移到目标之前')
  const after = moveRailSection(RAIL_SECTION_IDS, 'environment', 'context', 'after')
  ok(after[0] === 'context' && after[1] === 'environment', '移到目标之后')
  ok(moveRailSection(RAIL_SECTION_IDS, 'context', 'context', 'before').join() === RAIL_SECTION_IDS.join(), '移到自己不变')

  ok(!RAIL_SECTION_IDS.includes('settings'), '不再有「设置」分区')
  ok(RAIL_SECTION_IDS.indexOf('context') === RAIL_SECTION_IDS.indexOf('environment') + 1, '上下文排在环境之后')
  ok(RAIL_SECTION_IDS.indexOf('stats') === RAIL_SECTION_IDS.indexOf('context') + 1, '会话统计排在上下文之后')
  ok(isRailSectionOpen(base, 's1', 'stats') === true, '会话统计默认展开')
  ok(canHideRailSection('stats') === true, '会话统计可隐藏')
  const legacy = resolveRailOrder(RAIL_SECTION_IDS.filter((id) => id !== 'stats'))
  ok(legacy.join() === RAIL_SECTION_IDS.join(), '旧存储缺会话统计时插回默认位置')
  const legacyMoved = resolveRailOrder(['changes', 'environment', 'settings', 'context'])
  ok(!legacyMoved.includes('settings'), '旧存储里的「设置」分区被忽略')
  ok(legacyMoved.length === RAIL_SECTION_IDS.length, '忽略「设置」后仍补齐全部分区')
  ok(legacyMoved.indexOf('stats') === 0 && legacyMoved.indexOf('stats') < legacyMoved.indexOf('changes'), '旧存储自定义顺序下会话统计插在下一个已知分区之前')
  const legacyStored = parseRailSections(JSON.stringify({ order: ['settings', 'context', 'environment'], hidden: ['settings', 'usage'], foldsBySession: { a: { collapsed: ['settings'], expanded: ['settings', 'context'] }, b: { collapsed: ['settings'], expanded: [] } } }))
  ok(legacyStored.order.join() === 'context,environment', '存储顺序里的「设置」被丢弃')
  ok(legacyStored.hidden.join() === 'usage', '存储隐藏列表里的「设置」被丢弃')
  ok(Object.keys(legacyStored.foldsBySession).join() === 'a' && legacyStored.foldsBySession.a.expanded.join() === 'context', '折叠记录里的「设置」被丢弃')
  ok(railSectionsAreDefault({ order: ['environment', 'settings'], hidden: ['settings'] }) === true, '只残留「设置」时仍算默认')

  ok(isRailSectionOpen(base, 's1', 'environment') === false, '环境默认折叠成一行')
  ok(isRailSectionOpen(base, 's1', 'context') === true, '上下文默认展开')
  ok(isRailSectionOpen(base, 's1', 'usage') === true, '额度默认展开')
  ok(isRailSectionOpen(base, 's1', 'connectors') === false, '连接器默认折叠')
  const folds = withRailSectionOpen(base, 's1', 'environment', true)
  ok(isRailSectionOpen({ ...base, foldsBySession: folds }, 's1', 'environment') === true, '展开默认折叠的分区')
  ok(isRailSectionOpen({ ...base, foldsBySession: folds }, 's2', 'environment') === false, '折叠状态按会话隔离')
  const closed = withRailSectionOpen(base, 's1', 'outputs', false)
  ok(isRailSectionOpen({ ...base, foldsBySession: closed }, 's1', 'outputs') === false, '折叠默认展开的分区')
  const reverted = withRailSectionOpen({ ...base, foldsBySession: closed }, 's1', 'outputs', true)
  ok(!('s1' in reverted), '回到默认状态时不留记录')

  let many = {}
  for (let i = 0; i < 105; i++) many = withRailSectionOpen({ ...base, foldsBySession: many }, 's' + i, 'outputs', false)
  ok(Object.keys(many).length === 100 && !('s0' in many) && 's104' in many, '最多记住 100 个会话并淘汰最旧')

  ok(canHideRailSection('environment') === false, '环境分区不可隐藏')
  ok(isRailSectionHidden({ hidden: ['environment'] }, 'environment') === false, '隐藏列表里的环境也不生效')
  ok(isRailSectionHidden({ hidden: ['usage'] }, 'usage') === true, '可隐藏其他分区')

  ok(railSectionsAreDefault(base) === true, '初始为默认')
  ok(railSectionsAreDefault({ order: [], hidden: ['usage'] }) === false, '隐藏分区后不是默认')
  ok(railSectionsAreDefault({ order: moved, hidden: [] }) === false, '调整顺序后不是默认')
  ok(railSectionsAreDefault({ order: [...RAIL_SECTION_IDS], hidden: [] }) === true, '顺序与默认一致仍算默认')

  const parsed = parseRailSections(JSON.stringify({ order: ['changes', 'x'], hidden: ['environment', 'usage'], foldsBySession: { a: { collapsed: ['outputs'], expanded: [] }, b: 3 } }))
  ok(parsed.order.join() === 'changes', '读取存储时丢弃未知分区')
  ok(parsed.hidden.join() === 'usage', '读取存储时丢弃不可隐藏的分区')
  ok(Object.keys(parsed.foldsBySession).join() === 'a', '读取存储时丢弃坏的折叠记录')
  ok(parseRailSections('{bad').order.length === 0, '存储损坏时回到空状态')
}
