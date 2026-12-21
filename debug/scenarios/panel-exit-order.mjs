export const meta = { description: '检查面板开合：占位一次到位、面板原位淡入淡出且进出对称、正文无裁切无重影，以及退场的鼠标隔离、键盘焦点和标签可见性' }

export default async function run({ cdp, newSession, waitFor, sleep, check, shot, box, report }) {
  const ev = expr => cdp.evaluate(expr)
  const dims = width => cdp.call('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false })
  const patch = settings => ev(`window.__yanStore.getState().patchSettings(${JSON.stringify(settings)})`)
  await dims(1600)
  await newSession(box.project)
  await patch({ theme: 'dark', windowGlass: 'off', workspaceTiles: false, reduceMotion: false })
  await waitFor(`document.documentElement.dataset.theme==='dark' && document.documentElement.dataset.glass==='off'`)
  await ev(`window.__yanStore.setState({messages:[{id:'wrap',role:'assistant',text:'这段文字用于核对面板开合时的换行。'.repeat(240),timestamp:Date.now()-12000}]})`)
  await ev(`window.__yanRightPanel.getState().setOpen(false)`)
  await waitFor(`!document.documentElement.matches('[data-window-resizing], [data-motion-hold]') && document.querySelector('.v3-root[data-panel="closed"]') && !document.querySelector('.t3-rp--docked')`)
  const chromePositions = `() => {
    const x = id => Math.round(document.querySelector('[data-testid="'+id+'"]').getBoundingClientRect().left)
    return [x('v3-head-panel-toggle'), x('v3-min'), x('v3-max'), x('v3-close')].join(',')
  }`
  const overviewX = `() => Math.round(document.querySelector('[data-testid="v3-head-sessionbar-toggle"]').getBoundingClientRect().left)`
  // 标签相对面板的位置：面板整体沿边位移时标签跟着走，但不能被挤压或在面板内跳动
  const tabX = `() => { const t = document.querySelector('.t3-rp--docked [data-testid="rp-new-tab"]'), p = document.querySelector('.t3-rp--docked [data-rp-surface]'); return t && p ? Math.round(t.getBoundingClientRect().left - p.getBoundingClientRect().left) : -1 }`
  // 重影：面板还看得见（不透明度 > 0.02）时与正文、顶栏标题或顶栏按钮有交叠；裁切：正文越出消息流可见区
  const ghostOf = `((r,op)=>{if(!r||op<=0.02)return 0;let a=0;for(const el of document.querySelectorAll('.v3-stream .v3-prose, .v3-head-left, .v3-head-actions > *')){const b=el.getBoundingClientRect();if(!b.width)continue;a=Math.max(a,Math.max(0,Math.min(r.right,b.right)-Math.max(r.left,b.left))*Math.max(0,Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)))}return Math.round(a)})`
  const clipOf = `(()=>{const s=document.querySelector('.v3-stream');if(!s)return 0;const v=s.getBoundingClientRect(),right=v.left+s.clientWidth;let c=0;for(const p of s.querySelectorAll('.v3-prose')){const b=p.getBoundingClientRect();if(b.bottom<v.top||b.top>v.bottom)continue;c=Math.max(c,b.right-right,v.left-b.left)}return Math.round(c)})`
  // 面板子树里正在跑的 CSS 动画/过渡数和最小不透明度（只看标签和内容，不含外层 surface 自己的淡入淡出）
  const subtreeOf = `((host)=>{const s=host.querySelector('[data-rp-surface]');const inner=[...host.querySelectorAll('.rp-tab-chip, .rp-surface:not([hidden]), [data-right-panel-surface-content]')];return {anims:inner.reduce((n,el)=>n+el.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getComputedTiming().duration>1).length,0),minOp:Math.min(1,...inner.map(el=>+getComputedStyle(el).opacity))}})`
  // 不透明度从开始变化到不再变化的时长（毫秒）
  const fadeSpan = (frames, out) => { const moving = frames.filter((f, i) => i && f.op !== frames[i - 1].op && (out ? f.op < 0.999 : f.op > 0.001)); return moving.length ? moving.at(-1).t - moving[0].t : 0 }
  report.exits = []
  // 先冷开一次（不计入检查）：首次挂载文件树的长帧会吞掉淡入开头几帧，对称性只比较热路径；冷开耗时另记在报告里
  await patch({panelMotionMs:0,reduceMotion:false})
  report.coldOpen = await ev(`new Promise(resolve => { const t=performance.now(); window.__yanRightPanel.getState().open({id:'files',kind:'files'}); requestAnimationFrame(()=>setTimeout(()=>resolve(Math.round(performance.now()-t)),0)) })`)
  await waitFor(`!!document.querySelector('.t3-rp--docked .rp-surface:not([hidden])')`,6000)
  await ev(`window.__yanRightPanel.getState().setOpen(false)`)
  await waitFor(`!document.querySelector('.t3-rp--docked')`,3000)
  report.entries = []
  for (const [ms, reduced] of [[300,false],[600,false],[0,false],[600,true]]) {
    await patch({panelMotionMs:ms,reduceMotion:reduced})
    await waitFor(`document.documentElement.style.getPropertyValue('--panel-dur')===${JSON.stringify(ms+'ms')} && (document.documentElement.dataset.reduceMotion==='true')===${reduced}`)
    const animated=ms>0&&!reduced
    // 逐帧读数放在帧回调之后的任务里，读到的是这一帧画到屏幕上的样子
    const entering=ev(`new Promise(resolve => {
      const t=performance.now(), frames=[]
      const chrome=${chromePositions}, overview=${overviewX}, tab=${tabX}
      function take() {
        const host=document.querySelector('.t3-rp--docked'), surface=host?.querySelector('[data-rp-surface]')
        const r=surface?.getBoundingClientRect(), op=surface?+getComputedStyle(surface).opacity:0
        frames.push({t:Math.round(performance.now()-t),slot:Math.round(host?.getBoundingClientRect().width ?? 0),panel:Math.round(r?.width ?? 0),op:+op.toFixed(3),subtree:host?${subtreeOf}(host):null,ghost:${ghostOf}(r,op),clip:${clipOf}(),overview:overview(),chrome:chrome(),tab:tab()})
      }
      take()
      window.__yanRightPanel.getState().open({id:'files',kind:'files'})
      function tick(){take();if(performance.now()-t<${ms+160})requestAnimationFrame(()=>setTimeout(tick,0));else resolve(frames)}
      requestAnimationFrame(()=>setTimeout(tick,0))
    })`)
    if (ms===600 && !reduced) { await sleep(160); await shot('right-panel-entering') }
    const frames=await entering
    const start=frames[0], end=frames.at(-1), shown=frames.filter(f=>f.slot>0)
    const entry={start,end,fadeFrames:frames.filter(f=>f.op>0.02&&f.op<0.98).length,fadeMs:fadeSpan(frames,false),
      slotSteps:shown.filter(f=>f.slot!==end.slot).length,
      overviewSteps:frames.filter(f=>f.overview<start.overview-12&&f.overview>end.overview+12).length,
      ghost:Math.max(0,...frames.map(f=>f.ghost)),clip:Math.max(0,...frames.map(f=>f.clip)),
      subtreeMoving:frames.filter(f=>f.subtree&&(f.subtree.anims>0||f.subtree.minOp<0.999)).length,
      fixedChrome:frames.every(f=>f.chrome===start.chrome), fixedTabs:end.tab>0&&frames.every(f=>f.tab===-1||f.tab===end.tab)}
    report.entries.push(entry)
    // 新设计：占位当帧给到终宽，顶栏按钮一次到位，面板只在自己的占位里淡入（不逐帧变宽）
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：占位一次到位、面板原位淡入，文件标签随面板整体移动、右上角控件不移动`,
      entry.fixedChrome&&entry.fixedTabs&&end.panel>200&&start.overview-end.overview>100&&entry.slotSteps===0&&entry.overviewSteps===0&&(animated?entry.fadeFrames>=3:entry.fadeFrames===0),entry)
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：打开过程中正文无裁切、无重影`,entry.ghost===0&&entry.clip<=1,entry)
    // 面板整体开合时子元素不叠加自己的单向入场；0ms、减少动效时整棵子树当帧到位
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：面板子树（标签、内容）没有自己的入场动画，始终不透明`,entry.subtreeMoving===0,entry)
    await waitFor(`!!document.querySelector('.t3-rp--docked .rp-surface:not([hidden])')`,6000)
    if (ms===600 && !reduced) {
      const tone=await ev(`(()=>{const bg=s=>getComputedStyle(document.querySelector(s)).backgroundColor;return {panel:bg('[data-rp-surface]'),main:bg('.v3-main'),content:bg('.t3-rp-frame__content')}})()`)
      check('深色右栏底色与主区同色，内容区不额外铺底',tone.panel===tone.main&&tone.panel!=='rgba(0, 0, 0, 0)'&&tone.content==='rgba(0, 0, 0, 0)',tone)
      const hit=await ev(`(() => {
        const toggle=document.querySelector('[data-testid="v3-head-panel-toggle"]'), pin=document.querySelector('[data-testid="v3-always-on-top"]'), add=document.querySelector('.t3-rp--docked [data-testid="rp-new-tab"]')
        const r=toggle.getBoundingClientRect(), a=add.getBoundingClientRect()
        return {noOverlap:a.right<=r.left, pinInHeader:!!pin.closest('.v3-head-actions'),
          reachable:[toggle,pin,add].every(node=>{const b=node.getBoundingClientRect();return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))})}
      })()`)
      check('置顶在聊天顶栏，右栏标签栏与固定控件均可点击',hit.noOverlap&&hit.pinInHeader&&hit.reachable,hit)
      await shot('right-panel-open-dark')
    }
    await ev(`(()=>{
      const host=document.querySelector('.t3-rp--docked'), surface=host.querySelector('[data-rp-surface]'), tab=host.querySelector('.rp-surface:not([hidden])'), prose=document.querySelector('.v3-prose'), t=performance.now(), frames=window.__exitFrames=[]
      const toggle=document.querySelector('[data-testid="v3-head-panel-toggle"]'), chrome=${chromePositions}, overview=${overviewX}, tabLeft=${tabX}
      function take(){const r=surface.getBoundingClientRect(), op=host.isConnected?+getComputedStyle(surface).opacity:0;frames.push({t:Math.round(performance.now()-t),connected:host.isConnected,slot:Math.round(host.getBoundingClientRect().width),op:+op.toFixed(3),ghost:host.isConnected?${ghostOf}(r,op):0,clip:${clipOf}(),content:tab.getBoundingClientRect().height>0,inert:host.inert,width:Math.round(prose.getBoundingClientRect().width),overview:overview(),chrome:chrome(),tab:tabLeft()})}
      take();toggle.click();function tick(){take();if(host.isConnected&&performance.now()-t<1500)requestAnimationFrame(()=>setTimeout(tick,0))}requestAnimationFrame(()=>setTimeout(tick,0))
    })()`)
    if (ms===600 && !reduced) { await sleep(95); await shot('right-panel-leaving') }
    await waitFor(`window.__exitFrames.at(-1)?.connected===false`,2500)
    const s=await ev(`(()=>{const f=window.__exitFrames,live=f.filter(x=>x.connected),first=f[0],end=f.at(-1);return {elapsed:end.t,first,last:live.at(-1),end,frames:f.map(x=>({t:x.t,op:x.op})),widths:new Set(f.map(x=>x.width)).size,keptWidth:live.every(x=>x.width===first.width),fixedSlot:live.every(x=>x.slot===first.slot),blank:live.some(x=>x.op>0.02&&!x.content),inactive:live.some(x=>x.inert),overviewSteps:f.filter(x=>x.overview>first.overview+12&&x.overview<end.overview-12).length,fadeFrames:live.filter(x=>x.op>0.02&&x.op<0.98).length,ghost:Math.max(0,...f.map(x=>x.ghost)),clip:Math.max(0,...f.map(x=>x.clip)),fixedChrome:f.every(x=>x.chrome===first.chrome),fixedTabs:live.every(x=>x.tab===first.tab)}})()`)
    s.fadeMs=fadeSpan(s.frames,true)
    delete s.frames
    report.exits.push(s)
    const e=report.entries.at(-1)
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：原位淡出、占位和顶栏按钮留到卸载，文件标签随面板整体移动、右上角控件不移动`,s.fixedChrome&&s.fixedTabs&&s.fixedSlot&&s.end.overview-s.first.overview>100&&s.overviewSteps===0&&(animated?s.fadeFrames>=3:s.fadeFrames===0),s)
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：内容保留至卸载，正文在卸载时一次扩宽，无裁切、无重影`,!s.blank&&s.end.width>s.first.width&&s.keptWidth&&s.widths===2&&s.ghost===0&&s.clip<=1,s)
    check(`右栏 ${ms}ms${reduced?' 减少动效':''}：遵守时长、退场时禁用交互`,animated?s.elapsed>=ms-30&&s.elapsed<ms+200&&s.last.op<0.1&&s.inactive:s.elapsed<120,s)
    // 采样落在帧回调后的任务里，帧数受主线程繁忙程度影响，对称只比时长
    if (animated) check(`右栏 ${ms}ms：进出对称（淡入、淡出时长相差不超过 15%）`,Math.abs(s.fadeMs-e.fadeMs)<=0.15*ms,{enter:{frames:e.fadeFrames,ms:e.fadeMs},exit:{frames:s.fadeFrames,ms:s.fadeMs}})
  }
  await patch({panelMotionMs:0,reduceMotion:false})
  const winPosition = `(${chromePositions})()`
  const winAtRest = await ev(winPosition)
  await ev(`window.__windowChrome=document.querySelector('.v3-window-chrome')`)
  await ev(`window.__yanRightPanel.getState().setOpen(true);window.__yanRightPanel.getState().setMaximized(true)`)
  await waitFor(`!!document.querySelector('[data-testid="rp-maximize"]')`)
  check('右栏最大化时窗口按钮不重挂且不遮挡还原按钮', await ev(`(()=>{
    const chrome=document.querySelector('.v3-window-chrome'), restore=document.querySelector('[data-testid="rp-maximize"]')
    const r=restore.getBoundingClientRect()
    return chrome===window.__windowChrome && JSON.stringify(${winPosition})===${JSON.stringify(JSON.stringify(winAtRest))} && r.right<=chrome.getBoundingClientRect().left && restore.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  })()`))
  await ev(`window.__yanRightPanel.getState().setOpen(false)`)
  await waitFor(`!document.querySelector('.t3-rp--docked')`)
  await patch({panelMotionMs:600,reduceMotion:false})
  // 原生视图（浏览器、远程控制）：面板开合、切回已访问标签、快速重开时外层 surface 和内层标签页都不位移，只淡入淡出
  const NATIVE_SAMPLE = (action, ms) => `new Promise(resolve=>{const t=performance.now(),f=[];const take=()=>{const host=document.querySelector('.t3-rp--docked'),s=host?.querySelector('[data-rp-surface]'),inner=host?.querySelector('.rp-surface:not([hidden])');f.push({t:Math.round(performance.now()-t),on:!!s,native:!!s?.classList.contains('t3-rp__surface--native'),op:s?+(+getComputedStyle(s).opacity).toFixed(3):0,tr:s?getComputedStyle(s).translate:'none',kind:inner?.dataset.kind??null,innerTr:inner?getComputedStyle(inner).translate:'none',innerAnims:inner?inner.getAnimations().filter(a=>a.playState==='running').length:0})};take();${action};const tick=()=>{take();if(performance.now()-t<${ms})requestAnimationFrame(()=>setTimeout(tick,0));else resolve(f)};requestAnimationFrame(()=>setTimeout(tick,0))})`
  const nativeMoved = (frames, kind) => frames.filter((f) => f.on && f.op > 0.01 && f.kind === kind && (!f.native || f.tr !== 'none' || f.innerTr !== 'none' || f.innerAnims > 0)).length
  const rp = `window.__yanRightPanel.getState()`
  report.native = {}
  for (const [kind, surface] of [['browser', `{id:'browser',kind:'browser'}`], ['remote', `{id:'remote:mock',kind:'remote',computerId:'mock-computer',title:'模拟远程'}`]]) {
    const runs = {}
    runs.open = await ev(NATIVE_SAMPLE(`${rp}.open(${surface})`, 800))
    if (kind === 'browser') {
      const opened = await ev(`(()=>{const b=document.querySelector('[data-testid="browser-pane-open"]');if(b){b.click();return 'clicked'}return document.querySelector('.v3-browser[data-active="1"]')?'live':'none'})()`)
      const live = await waitFor(`!!document.querySelector('.v3-browser[data-active="1"]')`, 10000).then(() => true, () => false)
      report.native.browserPage = { opened, live }
      await sleep(600)
    }
    runs.close = await ev(NATIVE_SAMPLE(`${rp}.setOpen(false)`, 800))
    runs.reopen = await ev(NATIVE_SAMPLE(`${rp}.setOpen(true)`, 800))
    runs.quick = await ev(NATIVE_SAMPLE(`${rp}.setOpen(false);setTimeout(()=>${rp}.setOpen(true),90)`, 900))
    await ev(`${rp}.open({id:'files',kind:'files'})`)
    await sleep(400)
    runs.switchBack = await ev(NATIVE_SAMPLE(`${rp}.open(${surface})`, 500))
    // 普通面板入场中途切到已访问的原生标签：进行中的位移当帧归零，之后只淡不移
    await ev(`${rp}.setOpen(false)`)
    await waitFor(`!document.querySelector('.t3-rp--docked')`, 3000)
    runs.midEntry = await ev(NATIVE_SAMPLE(`${rp}.open({id:'files',kind:'files'});setTimeout(()=>${rp}.open(${surface}),150)`, 900))
    const counts = Object.fromEntries(Object.entries(runs).map(([name, frames]) => [name, { frames: frames.length, shown: frames.filter((f) => f.on && f.kind === kind).length, moved: nativeMoved(frames, kind), fade: frames.filter((f) => f.op > 0.02 && f.op < 0.98).length }]))
    report.native[kind] = counts
    const label = kind === 'browser' ? '浏览器' : '远程控制（模拟）'
    const browserLive = kind !== 'browser' || report.native.browserPage?.live === true
    check(`${label}：开、关、重开、快速重开、切回已访问标签，外层与内层都不位移、标签页无单向入场（各段都有有效展示样本${kind === 'browser' ? '，浏览器确实在线' : ''}）`, browserLive && Object.values(counts).every((c) => c.moved === 0) && counts.open.shown >= 5 && counts.close.shown >= 5 && counts.reopen.shown >= 5 && counts.quick.shown >= 5 && counts.switchBack.shown >= 3, { browserPage: report.native.browserPage, counts })
    check(`${label}：开合仍有淡入淡出`, counts.open.fade >= 3 && counts.close.fade >= 3, counts)
    const mid = runs.midEntry, firstNative = mid.findIndex((f) => f.kind === kind)
    const slidingBefore = firstNative > 0 ? mid.slice(0, firstNative).filter((f) => f.on && f.kind === 'files' && f.op > 0.01 && f.tr !== 'none').length : 0
    const afterSwitch = firstNative >= 0 ? mid.slice(firstNative).filter((f) => f.on && f.op > 0.01) : []
    report.native[kind].midEntryDetail = { firstNative, slidingBefore, afterSwitch: afterSwitch.length, firstAfter: afterSwitch[0] ?? null }
    check(`${label}：普通面板入场中途切过去，进行中的位移当帧归零、之后只淡不移`, slidingBefore >= 2 && afterSwitch.length >= 5 && afterSwitch.every((f) => f.native && f.tr === 'none' && f.innerTr === 'none') && counts.midEntry.moved === 0, report.native[kind].midEntryDetail)
    if (kind === 'browser') {
      // 原生面板跨让位阈值缩窗：重新等让位期间右栏外壳和原生视图一起下线，让完位一起回来；全程不出 Sheet、不位移
      await waitFor(`!!document.querySelector('.v3-browser[data-active="1"]') && document.querySelector('.v3-root').dataset.panel==='inline'`, 5000).catch(() => {})
      await sleep(700)
      const sw = await ev(`parseFloat(getComputedStyle(document.querySelector('.v3-root')).getPropertyValue('--sidebar-width'))||288`)
      const shrinkTo = Math.min(1000, 780 + Math.floor(sw / 2))
      await ev(`(()=>{const t=performance.now(),f=window.__shrink=[];const take=()=>{const root=document.querySelector('.v3-root'),host=document.querySelector('.t3-rp--docked'),s=host?.querySelector('[data-rp-surface]'),inner=host?.querySelector('.rp-surface:not([hidden])');f.push({t:Math.round(performance.now()-t),w:innerWidth,side:root.dataset.side,panel:root.dataset.panel,sheet:document.documentElement.hasAttribute('data-rp-sheet-open')||!!document.querySelector('.t3-rp-frame__sheet[data-open]'),on:!!s,open:!!s?.classList.contains('t3-rp__surface--open'),native:!!s?.classList.contains('t3-rp__surface--native'),op:s?+(+getComputedStyle(s).opacity).toFixed(3):0,tr:s?getComputedStyle(s).translate:'none',kind:inner?.dataset.kind??null,live:!!document.querySelector('.v3-browser[data-active="1"]')})};take();const tick=()=>{take();if(performance.now()-t<2600)requestAnimationFrame(()=>setTimeout(tick,0))};requestAnimationFrame(()=>setTimeout(tick,0))})()`)
      await sleep(100)
      await dims(shrinkTo)
      await sleep(2700)
      const f = await ev(`window.__shrink`)
      const after = f.filter((x) => x.w <= shrinkTo)
      const shrink = { sw, shrinkTo, frames: f.length, after: after.length, sheet: f.filter((x) => x.sheet).length, moved: f.filter((x) => x.on && x.op > 0.01 && x.kind === 'browser' && (!x.native || x.tr !== 'none')).length, liveWithoutShell: f.filter((x) => x.live && !(x.on && x.open)).length, heldFrames: after.filter((x) => x.panel === 'closed').length, end: f.at(-1), timeline: f.filter((x, k) => !k || x.side !== f[k - 1].side || x.panel !== f[k - 1].panel || x.live !== f[k - 1].live || x.open !== f[k - 1].open).map((x) => x.t + ':' + x.w + '/' + x.side + '/' + x.panel + (x.open ? '/open' : x.on ? '/closing' : '/-') + (x.live ? '/live' : '')) }
      report.native.shrink = shrink
      check('原生面板跨让位阈值缩窗：全程不出现 Sheet、不位移', after.length >= 10 && shrink.sheet === 0 && shrink.moved === 0, shrink)
      check('原生面板跨让位阈值缩窗：原生视图在线与右栏实际展示一致（外壳收起时不在线），让完位后一起恢复', shrink.liveWithoutShell === 0 && shrink.end.panel === 'inline' && shrink.end.side === 'closed' && shrink.end.live && shrink.end.native && shrink.end.op === 1 && shrink.end.tr === 'none', shrink)
      await dims(1600)
      await waitFor(`document.querySelector('.v3-root').dataset.side==='open' && document.querySelector('.v3-root').dataset.panel==='inline'`, 5000).catch(() => {})
      await sleep(700)
    }
    await ev(`${rp}.setOpen(false)`)
    await waitFor(`!document.querySelector('.t3-rp--docked')`, 3000)
    await ev(`${rp}.close(${JSON.stringify(kind === 'browser' ? 'browser' : 'remote:mock')})`).catch(() => {})
  }
  // 让位状态机（600ms 慢放）：逐帧采样根节点状态、磁贴节点与聊天列宽度
  const LAYOUT_SAMPLE = (action, ms) => `new Promise(resolve=>{const t=performance.now(),f=[];const take=()=>{const root=document.querySelector('.v3-root'),tile=document.querySelector('[data-testid="rp-dock-column-left"]'),inner=tile?.querySelector('.rp-surface'),s=document.querySelector('.t3-rp--docked [data-rp-surface]');f.push({t:Math.round(performance.now()-t),side:root.dataset.side,panel:root.dataset.panel,sheet:document.documentElement.hasAttribute('data-rp-sheet-open')||!!document.querySelector('.t3-rp-frame__sheet[data-open]'),docked:!!s,op:s?+(+getComputedStyle(s).opacity).toFixed(3):0,tile:!!tile,same:!!tile&&tile===window.__tileNode&&inner===window.__tileInner&&inner?.__kept===1,tileW:tile?Math.round(tile.getBoundingClientRect().width):0,chat:document.querySelector('.v3-chat')?.clientWidth??0})};take();${action};const tick=()=>{take();if(performance.now()-t<${ms})requestAnimationFrame(()=>setTimeout(tick,0));else resolve(f)};requestAnimationFrame(()=>setTimeout(tick,0))})`
  const timelineOf = (f) => f.filter((x, k) => !k || x.side !== f[k - 1].side || x.panel !== f[k - 1].panel || x.docked !== f[k - 1].docked || x.sheet !== f[k - 1].sheet).map((x) => x.t + ':' + x.side + '/' + x.panel + (x.docked ? '/docked' : '') + (x.sheet ? '/SHEET' : ''))
  const rootIs = (side, panel) => `document.querySelector('.v3-root').dataset.side==='${side}' && document.querySelector('.v3-root').dataset.panel==='${panel}'`
  // 界面缩放会让 CSS 宽度小于设定的窗口宽：门槛按 CSS 像素算，再换回设定值
  const zoom = (await ev(`innerWidth`)) / 1600
  report.yieldMachine = { zoom }
  // a) 已有左磁贴时再开右栏（CSS 宽 1200：左磁贴单独能并排，加一列右栏需 1100 须让位）：等侧栏让位期间左磁贴照常显示，磁贴节点不重挂、内部状态保留
  await dims(Math.round(1200 / zoom))
  await ev(`${rp}.open({id:'files',kind:'files'})`)
  await ev(`${rp}.moveToDock('files','left')`)
  await ev(`${rp}.setOpen(false)`)
  await waitFor(`!!document.querySelector('[data-testid="rp-dock-column-left"] .rp-surface') && !document.querySelector('.t3-rp--docked') && document.querySelector('.v3-root').dataset.side==='open'`, 6000)
  await sleep(800)
  await ev(`(()=>{window.__tileNode=document.querySelector('[data-testid="rp-dock-column-left"]');window.__tileInner=window.__tileNode.querySelector('.rp-surface');window.__tileInner.__kept=1})()`)
  {
    const open = await ev(LAYOUT_SAMPLE(`${rp}.setOpen(true)`, 1900))
    const close = await ev(LAYOUT_SAMPLE(`${rp}.setOpen(false)`, 1900))
    const held = open.filter((x) => !x.docked && x.side !== 'closed' && x.t > 0)
    const r = { open: timelineOf(open), close: timelineOf(close), heldFrames: held.length, heldTileW: [...new Set(held.map((x) => x.tileW))], lost: open.concat(close).filter((x) => !x.same).length, minChat: Math.min(...open.concat(close).map((x) => x.chat)), sheet: open.concat(close).filter((x) => x.sheet).length, openEnd: open.at(-1), closeEnd: close.at(-1) }
    report.yieldMachine.tiles = r
    check('已有左磁贴时开右栏：等让位期间左磁贴照常显示，开合全程磁贴节点不重挂、内部状态保留', held.length >= 5 && r.lost === 0, r)
    check('已有左磁贴时开右栏：全程不出 Sheet，聊天列不小于 480，让完位右栏并排、关完侧栏回来', r.sheet === 0 && r.minChat >= 480 && r.openEnd.docked && r.openEnd.panel === 'inline' && r.openEnd.side === 'closed' && !r.closeEnd.docked && r.closeEnd.side === 'open', r)
  }
  await ev(`${rp}.moveToRight('files')`)
  await ev(`${rp}.setOpen(false)`)
  await waitFor(`!document.querySelector('[data-testid="rp-dock-column-left"]') && !document.querySelector('.t3-rp--docked')`, 4000)
  // b) 手动收起侧栏、侧栏还在淡出占宽时立即开右栏：等退完再挂成 inline，不先开 Sheet
  await dims(1000)
  await waitFor(rootIs('open', 'closed'), 4000).catch(() => {})
  await sleep(700)
  {
    const f = await ev(LAYOUT_SAMPLE(`document.querySelector('[data-testid="v3-rail-toggle"]').click();setTimeout(()=>${rp}.setOpen(true),80)`, 1900))
    const r = { timeline: timelineOf(f), sheet: f.filter((x) => x.sheet).length, end: f.at(-1) }
    report.yieldMachine.manualClose = r
    check('手动收侧栏后立即开右栏：侧栏退场期间右栏等待，退完直接 inline，全程不出 Sheet', r.sheet === 0 && r.end.docked && r.end.panel === 'inline' && r.end.side === 'closed', r)
  }
  // c1) 右栏退场中手动展开侧栏：旧退场当帧结束（占位计时一并停掉），聊天列不小于 420，之后不再回到退场
  await sleep(500)
  {
    const f = await ev(LAYOUT_SAMPLE(`${rp}.setOpen(false);setTimeout(()=>document.querySelector('[data-testid="v3-rail-toggle"]').click(),150)`, 1500))
    const k = f.findIndex((x, i) => i && x.side === 'open')
    const before = k > 0 ? f.slice(1, k) : []
    const after = k > 0 ? f.slice(k) : []
    const r = { timeline: timelineOf(f), leavingBefore: before.filter((x) => x.docked && x.op < 0.98).length, staleAfter: after.filter((x) => x.docked || x.panel !== 'closed').length, minChatAfter: Math.min(...after.map((x) => x.chat)), end: f.at(-1) }
    report.yieldMachine.expandMidExit = r
    check('右栏退场中手动展开侧栏：旧退场当帧结束并重算，聊天列不小于 420，之后不再回到退场', k > 0 && r.leavingBefore >= 2 && after.length >= 10 && r.staleAfter === 0 && r.minChatAfter >= 420 && r.end.side === 'open', r)
  }
  // c2) 右栏退场中缩窗到放不下旧快照：同样立即结束
  await dims(1600)
  await waitFor(rootIs('open', 'closed'), 4000).catch(() => {})
  await ev(`${rp}.setOpen(true)`)
  await waitFor(rootIs('open', 'inline'), 4000)
  await sleep(900)
  {
    await ev(`(()=>{window.__shrinkExit=${LAYOUT_SAMPLE(`${rp}.setOpen(false)`, 1300)}})()`)
    await sleep(180)
    await dims(1000)
    const f = await ev(`window.__shrinkExit`)
    const w = await ev(`innerWidth`)
    const k = f.findIndex((x, i) => i && x.chat > 0 && !x.docked)
    const r = { width: w, timeline: timelineOf(f), leavingBefore: k > 0 ? f.slice(1, k).filter((x) => x.docked && x.op < 0.98).length : 0, endedAt: k > 0 ? f[k].t : null, docked: f.filter((x) => x.docked).map((x) => x.t).slice(-3), minChat: k > 0 ? Math.min(...f.slice(k).map((x) => x.chat)) : 0, lagFrames: k > 0 ? f.slice(1, k).filter((x) => x.chat < 420).length : null, sheet: f.filter((x) => x.sheet).length, end: f.at(-1) }
    report.yieldMachine.shrinkMidExit = r
    check('右栏退场中缩窗到放不下旧快照：旧退场立即结束（远早于 600ms 退场时长），结束后聊天列不小于 420，不出 Sheet', r.leavingBefore >= 2 && r.endedAt !== null && r.endedAt < 450 && r.minChat >= 420 && r.sheet === 0 && !r.end.docked && r.end.panel === 'closed', r)
  }
  await dims(1600)
  await waitFor(`document.querySelector('.v3-root').dataset.side==='open'`, 4000).catch(() => {})
  await sleep(700)
  // 停靠侧栏退场期（600ms 慢放）：侧栏和分隔条都不可操作，指针打不到分隔条，真实拖动也拖不动宽度
  const splitBox=await ev(`(()=>{const r=document.querySelector('[data-testid="v3-sidebar-resizer"]').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  const widthBefore=await ev(`window.__yanUiV3?.getState?.().sidebarWidth ?? getComputedStyle(document.querySelector('.v3-root')).getPropertyValue('--sidebar-width')`)
  await ev(`(()=>{const b=document.querySelector('[data-testid="v3-rail-toggle"]');b.focus();b.click();const t=performance.now(),f=window.__sideExit=[];const x=${splitBox.x},y=${splitBox.y}
    const take=()=>{const root=document.querySelector('.v3-root'),split=document.querySelector('[data-testid="v3-sidebar-resizer"]'),hit=document.elementFromPoint(x,y);f.push({t:Math.round(performance.now()-t),leaving:root.hasAttribute('data-side-leaving'),splitLive:!!split&&!split.closest('[inert]')&&getComputedStyle(split).pointerEvents!=='none',hitSplit:!!hit?.closest('.v3-sidebar-resizer'),hitSide:!!hit?.closest('.v3-side')&&!hit.closest('[inert]'),sideInert:!!document.querySelector('.v3-side')?.inert})}
    take();const tick=()=>{take();if(performance.now()-t<800)requestAnimationFrame(()=>setTimeout(tick,0))};requestAnimationFrame(()=>setTimeout(tick,0))})()`)
  await sleep(35)
  const returned=await ev(`document.activeElement?.dataset.testid==='v3-rail-toggle'`)
  for(const type of ['keyDown','keyUp']) await cdp.call('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
  const tabbed=await ev(`({inSide:!!document.activeElement?.closest('.v3-side'),onSplit:!!document.activeElement?.closest('.v3-sidebar-resizer'),leaving:document.querySelector('.v3-root').hasAttribute('data-side-leaving')})`)
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',x:splitBox.x,y:splitBox.y,button:'left',clickCount:1})
  for (const dx of [20,60,120]) await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:splitBox.x+dx,y:splitBox.y,button:'left'})
  const dragging=await ev(`document.documentElement.hasAttribute('data-splitter-dragging')`)
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:splitBox.x+120,y:splitBox.y,button:'left',clickCount:1})
  await sleep(900)
  const sideExit=await ev(`(()=>{const f=window.__sideExit,live=f.filter(x=>x.leaving);return {frames:f.length,leavingFrames:live.length,splitLive:live.filter(x=>x.splitLive).length,hitSplit:live.filter(x=>x.hitSplit).length,hitSide:live.filter(x=>x.hitSide).length,inert:live.every(x=>x.sideInert)}})()`)
  const widthAfter=await ev(`window.__yanUiV3?.getState?.().sidebarWidth ?? getComputedStyle(document.querySelector('.v3-root')).getPropertyValue('--sidebar-width')`)
  const closedAfter=await ev(`document.querySelector('.v3-root').dataset.side==='closed'`)
  report.sideExit={...sideExit,tabbed,dragging,widthBefore,widthAfter,closedAfter,returned}
  check('停靠左栏收起即归还焦点，退场中 Tab 不进入侧栏和分隔条',returned&&tabbed.leaving&&!tabbed.inSide&&!tabbed.onSplit,report.sideExit)
  check('停靠左栏退场全程：侧栏 inert，分隔条已撤或不接指针，指针点不到侧栏和分隔条',sideExit.leavingFrames>=10&&sideExit.inert&&sideExit.splitLive===0&&sideExit.hitSplit===0&&sideExit.hitSide===0,report.sideExit)
  check('停靠左栏退场中按住分隔条拖动不生效：不进入拖动、宽度不变、退场照常完成',!dragging&&String(widthBefore)===String(widthAfter)&&closedAfter,report.sideExit)
  await dims(640)
  await waitFor(`!!document.querySelector('.v3-root[data-narrow="1"]')`,6000)
  await ev(`document.querySelector('[data-testid="v3-rail-toggle"]').click()`)
  const drawer=`document.querySelector('[data-testid="v3-sidebar-drawer"]')`
  await waitFor(`!!${drawer}?.hasAttribute('data-open') && !!document.querySelector('[data-slot="sheet-backdrop"]')`,6000)
  await sleep(700)
  // 真实鼠标点遮罩关闭；退场期间再点抽屉还看得见的位置，点击不能落到侧栏里的可操作元素上，主区保持隔离直到退完
  const spots=await ev(`(()=>{const d=${drawer}.getBoundingClientRect();return {backdrop:{x:Math.floor((d.right+innerWidth)/2),y:Math.floor((d.top+d.bottom)/2)},drawer:{x:Math.floor((d.left+d.right)/2),y:Math.floor(d.top+80)}}})()`)
  await ev(`(()=>{window.__exitHits=[];document.addEventListener('click',e=>{const t=e.target;window.__exitHits.push({backdrop:!!t.closest?.('[data-slot="sheet-backdrop"]'),inDrawer:!!t.closest?.('[data-testid="v3-sidebar-drawer"]'),actionable:!!t.closest?.('.v3-srow, button, a, [role="button"], input')&&!t.closest('[inert]')})},{capture:true})})()`)
  for(const type of ['mousePressed','mouseReleased']) await cdp.call('Input.dispatchMouseEvent',{type,x:spots.backdrop.x,y:spots.backdrop.y,button:'left',clickCount:1})
  await sleep(60)
  const during=await ev(`(()=>{const d=${drawer},r=d.getBoundingClientRect();return {open:d.hasAttribute('data-open'),visible:r.right>10&&+getComputedStyle(d).opacity>0.05,mainInert:document.querySelector('.v3-main').inert}})()`)
  for(const type of ['mousePressed','mouseReleased']) await cdp.call('Input.dispatchMouseEvent',{type,x:spots.drawer.x,y:spots.drawer.y,button:'left',clickCount:1})
  const hits=await ev(`window.__exitHits`)
  report.drawerExit={spots,during,hits}
  check('窄窗抽屉：真实鼠标点遮罩关闭，退场中抽屉仍可见、主区仍隔离',hits[0]?.backdrop===true&&!during.open&&during.visible&&during.mainInert,report.drawerExit)
  check('窄窗抽屉退场中点到抽屉位置不触发侧栏里的操作',hits.length>=2&&!hits[1].actionable,report.drawerExit)
  await waitFor(`!document.querySelector('.v3-main').inert`,3000)
  check('抽屉退完才释放主区并归还焦点',await ev(`!document.querySelector('.v3-main').inert&&!${drawer}?.hasAttribute('data-open')&&document.activeElement?.dataset.testid==='v3-rail-toggle'`))
  const narrowWin = await ev(winPosition)
  await ev(`document.querySelector('[data-testid="v3-head-panel-toggle"]').click()`)
  await waitFor(`!!document.querySelector('.t3-rp-frame__sheet') && document.documentElement.hasAttribute('data-rp-sheet-open')`)
  await waitFor(`getComputedStyle(document.querySelector('.rp-sheet-overlay')).opacity==='1'`)
  const narrow = await ev(`(()=>{
    const sheet=document.querySelector('.t3-rp-frame__sheet'), main=document.querySelector('.v3-root'), chrome=document.querySelector('.v3-window-chrome')
    return {sheet:getComputedStyle(sheet).backgroundColor,main:getComputedStyle(main).backgroundColor,top:sheet.getBoundingClientRect().top,chrome:chrome.getBoundingClientRect().bottom,win:${winPosition}}
  })()`)
  check('窄窗右栏底色仍与主区同色，窗口按钮位置不变', narrow.sheet === narrow.main && narrow.sheet !== 'rgba(0, 0, 0, 0)' && narrow.top >= narrow.chrome - 1 && JSON.stringify(narrow.win) === JSON.stringify(narrowWin), narrow)
  await shot('right-panel-sheet-dark')
}
