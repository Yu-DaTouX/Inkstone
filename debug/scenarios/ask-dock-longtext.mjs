import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '长文本下的审批卡与问答卡：长命令、多原因、长问题与长选项，不同窗口尺寸截图并量按钮与选项是否要滚动才看得到，不调用真实模型' }

// 第一行就退出：场景只看审批卡，就算误点允许也不会执行后面的命令；远端、路径都是假的
const SCRIPT = [
  'exit 0  # 场景演示，下面的命令不会执行',
  'set -euo pipefail',
  'cd "$(git rev-parse --show-toplevel)"',
  '# 1. 构建并跑一遍发布前检查，任何一步失败就停下',
  'npm ci --no-audit --no-fund && npm run typecheck && npm run build && npm run test:unit -- release',
  'VERSION=$(node -p "require(\'./package.json\').version")',
  'echo "准备发布 v$VERSION，目标分支 main，远端 demo-origin（本机假仓库）"',
  '# 2. 把本地整理过的历史覆盖到远端，旧的 release/0.20.x 分支和标签一起清掉',
  'git fetch demo-origin --prune --tags',
  'git push demo-origin main --force-with-lease=main:demo-origin/main --force',
  'git push demo-origin --delete release/0.20.x release/0.20.x-hotfix',
  'git tag -a "v$VERSION" -m "Inkstone v$VERSION：审批卡与问答卡长文本优化、手机版安装包、自动更新改为三小时检查一次" && git push demo-origin "v$VERSION"',
  '# 3. 对外发布 npm 包（yan-cli），再把旧的 stash 和未跟踪文件清掉',
  'npm publish --dry-run --access public --tag latest ./demo-not-exist/yan-cli',
  'git stash drop stash@{0} || true',
  'git clean -fdx -e .local-docs -e node_modules/.cache',
  'echo "发布完成：demo-origin/releases/v$VERSION"'
].join('\n')

const QUESTION = {
  question: [
    '审批卡和问答卡遇到长内容时要滚动才能看到按钮，我看了三种改法，各有取舍：',
    '',
    '现在审批卡最高 60% 窗口高，问答卡正文区最高 320px，整个停靠区又被限制在 45% 窗口高或 28rem 以内，三层限制叠在一起，长命令或长问题一出来，选项和「允许」按钮就被挤到下面，要先滚动正文区，再滚动停靠区。',
    '另外命令区用的是 12px 等宽字、行距也紧，长命令在 1280×800 的窗口里每行只能放五十来个字符，读起来吃力。',
    '',
    '你倾向哪一种？选完我按这个方向改，改完给你看前后对比图。'
  ].join('\n'),
  options: [
    '按钮和选项固定在卡片底部不随正文滚动，正文（命令、原因、问题说明）超过几行就折叠成摘要，点「展开」再看全文；字号统一提到正文大小',
    '整张卡片放大到最多占窗口 75% 高，去掉停靠区和卡片之间的双层滚动，只保留卡片内一处滚动；字号不变，但命令区行距放宽、长行自动换行',
    '保持现在的布局，只把命令和问题说明的字号从 12px 提到 13px，其他不动，等以后迁到 coss ui 组件时再统一重做这两张卡片'
  ]
}

const MEASURE = `(() => {
  const dock = document.querySelector('[data-ask-dock]')
  const list = dock?.querySelector('.ask-dock-list')
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) } }
  const scroller = (el) => el ? { scrollH: el.scrollHeight, clientH: el.clientHeight, overflow: el.scrollHeight - el.clientHeight } : null
  const listRect = list?.getBoundingClientRect()
  const visibleIn = (el) => {
    if (!el || !listRect) return null
    const b = el.getBoundingClientRect()
    let clip = { top: listRect.top, bottom: listRect.bottom }
    for (let p = el.parentElement; p && p !== list; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (/(auto|scroll|hidden)/.test(cs.overflowY)) { const pb = p.getBoundingClientRect(); clip = { top: Math.max(clip.top, pb.top), bottom: Math.min(clip.bottom, pb.bottom) } }
    }
    return b.top >= clip.top - 1 && b.bottom <= clip.bottom + 1 && b.bottom <= innerHeight
  }
  const font = (el) => el ? parseFloat(getComputedStyle(el).fontSize) : null
  const approval = dock?.querySelector('.v3-approval')
  const detail = approval?.querySelector('.v3-approval-detail')
  const q = dock?.querySelector('.v3-qcard')
  const options = q ? [...q.querySelectorAll('.v3-qoption-row')] : []
  const once = approval?.querySelector('[data-testid="v3-approval-once"]')
  return {
    viewport: { w: innerWidth, h: innerHeight },
    dock: r(dock),
    list: { ...r(list), ...scroller(list) },
    approval: approval ? {
      card: r(approval),
      body: scroller(approval.querySelector('.v3-approval-body')),
      detail: detail ? { ...r(detail), ...scroller(detail), font: font(detail), lineH: parseFloat(getComputedStyle(detail).lineHeight) } : null,
      reasonsFont: font(approval.querySelector('.v3-approval-reasons')),
      onceVisible: visibleIn(once),
      denyVisible: visibleIn(approval.querySelector('[data-testid="v3-approval-deny"]')),
      onceDisabled: !!once && (once.hasAttribute('disabled') || once.getAttribute('aria-disabled') === 'true' || once.hasAttribute('data-disabled')),
      readHint: !!approval.querySelector('[data-testid="v3-approval-read-hint"]')
    } : null,
    question: q ? {
      card: r(q),
      body: scroller(q.querySelector('.v3-qbody')),
      msgFont: font(q.querySelector('.v3-qmsg')),
      msgBox: scroller(q.querySelector('.v3-qmsg')),
      optList: scroller(q.querySelector('.v3-qoptions-list')),
      titleFont: font(q.querySelector('.v3-qtitle')),
      optionFont: font(options[0]?.querySelector('.v3-qoption-t')),
      options: options.map((o) => ({ ...r(o), visible: visibleIn(o) })),
      formSubmitVisible: q.querySelector('[data-testid="v3-question-form-submit"]') ? visibleIn(q.querySelector('[data-testid="v3-question-form-submit"]')) : null
    } : null
  }
})()`

const FORM = {
  question: [
    '打包前还要确认几件事。Windows 安装包和便携版都会打；安卓 APK 用正式签名还是调试签名取决于你本机有没有配好密钥；iOS 只能出未签名的 ipa，需要你自己用 AltStore 或 Sideloadly 签名后安装。',
    '另外这次改动比较多（审批卡、问答卡、手机版、自动更新），更新说明我先按提交记录草拟了一版，你可以在最后一栏补充想强调的内容。'
  ].join('\n'),
  fields: [
    { name: 'bump', label: '版本号', kind: 'choice', options: ['补丁 0.20.2（只有修复）', '次版本 0.21.0（有新功能）'] },
    { name: 'platforms', label: '打包平台', kind: 'multi', options: ['Windows 安装包', 'Windows 便携版', '安卓 APK', 'iOS 未签名 ipa'] },
    { name: 'date', label: '发布日期', kind: 'date' },
    { name: 'retries', label: '失败重试次数', kind: 'range', min: 0, max: 5 },
    { name: 'notes', label: '更新说明补充', kind: 'text', optional: true }
  ]
}

export default async function run({ cdp, box, waitFor, check, report, sleep, newSession, shot, log, state }) {
  const ev = (expr) => cdp.evaluate(expr)
  const file = join(box.project, 'longtext-tools.json')
  writeFileSync(file, JSON.stringify([
    { name: 'bash', args: { command: SCRIPT, description: '发布 v0.21.0：构建、强推、删旧分支、打标签、发 npm 包、清理' } },
    { name: 'question', args: QUESTION },
    { name: 'question', args: FORM }
  ]))
  await state(`s.patchSettings({ lang: 'zh-CN', theme: '${process.env.LT_THEME ?? 'dark'}' })`)
  const sizes = (process.env.LT_SIZES ?? '1280x800,1440x900,1100x700').split(',').map((v) => v.split('x').map(Number))

  for (const [width, height] of sizes) {
    const tag = `${width}x${height}`
    await cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await newSession()
    await sleep(600)
    await ev(`window.__yanStore.getState().send(${JSON.stringify(`TOOLFILE=${file} 发布新版本`)})`)
    await waitFor(`!!document.querySelector('[data-ask-dock] .v3-approval')`, 60000, 50)
    await sleep(1200)
    const a = await ev(MEASURE)
    report[`approval-${tag}`] = a
    log(`approval ${tag}`, a.approval, a.list)
    await shot(`approval-${tag}`)
    check(`${tag} 审批卡「允许一次」不用滚动就看得到`, a.approval?.onceVisible === true, a.approval)
    check(`${tag} 高危命令没读完前「允许一次」不可点`, a.approval?.onceDisabled === true, a.approval)
    // 只滚一层：把正文滚到底，命令末尾进入视野后才能批准。
    await ev(`(() => { const b = document.querySelector('[data-ask-dock] .v3-approval-body'); if (b) b.scrollTop = b.scrollHeight })()`)
    await sleep(400)
    const after = await ev(`(() => {
      const once = document.querySelector('[data-ask-dock] .v3-approval [data-testid="v3-approval-once"]') || [...document.querySelectorAll('[data-ask-dock] .v3-approval-foot button')].pop()
      const hint = document.querySelector('[data-ask-dock] [data-testid="v3-approval-read-hint"]')
      return { disabled: !!once && (once.disabled || once.getAttribute('aria-disabled') === 'true' || once.hasAttribute('data-disabled')), hint: !!hint }
    })()`)
    await shot(`approval-read-${tag}`)
    check(`${tag} 正文滚到底后「允许一次」可点`, after.disabled === false && after.hint === false, after)
    await state(`(() => { const x = s.approvals[0]; if (x) void s.answerApproval(x.id, 'deny') })()`)
    await waitFor(`!!document.querySelector('[data-ask-dock] .v3-qcard .v3-qoption-row')`, 60000, 50)
    await sleep(1200)
    const b = await ev(MEASURE)
    report[`question-${tag}`] = b
    log(`question ${tag}`, b.question, b.list)
    await shot(`question-${tag}`)
    check(`${tag} 问答卡所有选项不用滚动就看得到`, !!b.question?.options.length && b.question.options.every((o) => o.visible), b.question)
    await state(`(() => { const q = (s.uiRequests || [])[0]; if (q) void s.answerUi({ id: q.id, value: q.options?.[0] ?? '' }) })()`)
    await waitFor(`!!document.querySelector('[data-ask-dock] [data-testid="v3-question-form-submit"]')`, 60000, 50)
    await sleep(1200)
    const c = await ev(MEASURE)
    report[`form-${tag}`] = c
    log(`form ${tag}`, c.question, c.list)
    await shot(`form-${tag}`)
    check(`${tag} 表单提问的「提交」不用滚动就看得到`, c.question?.formSubmitVisible === true, c.question)
    await state(`(() => { const q = (s.uiRequests || [])[0]; if (q) void s.answerUi({ id: q.id, cancelled: true }) })()`)
    await waitFor(`(() => { const s = window.__yanStore.getState(); return !s.session?.isAgentRunning && !s.session?.isStreaming })()`, 60000, 100)
    await sleep(500)
  }
}
