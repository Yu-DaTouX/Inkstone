export const meta = { description: '小窗口会话栏开合时，正文右缘逐帧跟着会话栏可见边缘走、从不压到栏上，底部不丢失' }

export default async function run({ cdp, newSession, waitFor, sleep, check, shot, report }) {
  const ev = expression => cdp.evaluate(expression)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1370, height: 850, deviceScaleFactor: 1, mobile: false })
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({theme:'light',workspaceTiles:false,rightPanelOpen:false,reduceMotion:false,panelMotionMs:280})`)
  const para = '窗口变窄时应保留原来的阅读位置。已完成的长段落只按最终宽度换行，不能在会话栏移动时反复重排。'
  const text = Array.from({ length: 12 }, (_, i) => `- 第 ${i+1} 项：${para.repeat(3)}`).join('\n')
  await ev(`window.__yanStore.setState(s=>({messages:[{id:'reflow-user',role:'user',text:'检查小窗口排版',timestamp:Date.now()-15000},{id:'reflow-answer',role:'assistant',text:${JSON.stringify(text)},timestamp:Date.now()-10000}],session:{...s.session,isAgentRunning:false,isStreaming:false},historyLoading:false,switchLoading:false}))`)
  const selector = '[data-turn-id="reflow-answer"] .v3-prose'
  await waitFor(`!!document.querySelector('${selector} li:last-child')`, 8000)
  await sleep(800)
  for (const action of ['open', 'reverse', 'close']) {
    const open = action !== 'close'
    const stats = await ev(`(async()=>{
      const prose=document.querySelector('${selector}'), box=prose.closest('.v3-stream'), row=prose.querySelector('li:last-child'), frames=[]
      const toggle=document.querySelector('[data-testid="v3-head-sessionbar-toggle"]')
      let closingFrames=0, barFrames=0, maxOverlap=-Infinity, maxGap=0, reopened=false
      // 会话栏的擦除和正文让位共用 --bar-open，可见边缘按同一个值算
      const edge=(bar)=>{const b=bar.getBoundingClientRect(), bo=parseFloat(getComputedStyle(bar.parentElement).getPropertyValue('--bar-open'))||0;return b.left+(1-bo)*b.width}
      const take=(painted)=>{
        const rect=prose.getBoundingClientRect(), bar=document.querySelector('.v3-sessionbar')
        if(bar){barFrames++;if(bar.hasAttribute('data-closing'))closingFrames++;maxOverlap=Math.max(maxOverlap,rect.right-edge(bar))}
        if(painted)maxGap=Math.max(maxGap,Math.abs(box.scrollHeight-box.clientHeight-box.scrollTop))
        frames.push({w:Math.round(rect.width),h:Math.round(rect.height),gap:Math.round(box.scrollHeight-box.clientHeight-box.scrollTop),y:Math.round(row.getBoundingClientRect().bottom)})
      }
      // 贴底在应用自己的 ResizeObserver 里补，后注册的观察者读到的才是这一帧要画出来的位置
      take(true);const ro=new ResizeObserver(()=>take(true));ro.observe(prose);toggle.click()
      const start=performance.now();while(performance.now()-start<750){await new Promise(requestAnimationFrame);take(false);if(${action === 'reverse'}&&!reopened&&closingFrames>=3){reopened=true;toggle.click()}}
      ro.disconnect()
      return {start:frames[0],end:frames.at(-1),closingFrames,barFrames,maxOverlap:Math.round(maxOverlap),maxGap:Math.round(maxGap),reopened,widths:new Set(frames.map(f=>f.w)).size, heights:new Set(frames.map(f=>f.h)).size, same:row===document.querySelector('${selector} li:last-child'), open:!!document.querySelector('.v3-sessionbar:not([data-closing])'), chat:document.querySelector('.v3-chat').clientWidth, toggle:document.querySelector('[data-testid="v3-head-sessionbar-toggle"]').getAttribute('aria-label')}
    })()`)
    report[action]=stats
    const changed = action==='reverse' ? stats.reopened && Math.abs(stats.start.w-stats.end.w)<=1 : Math.abs(stats.start.w-stats.end.w)>30
    check(`${action}：目标列宽、节点与贴底位置正确`,stats.open===open && stats.same && changed && Math.abs(stats.end.gap)<=2,stats)
    check(`${action}：开合过程中正文始终贴底`,stats.maxGap<=2,stats)
    check(`${action}：正文右缘逐帧不压到会话栏可见边缘`,stats.barFrames>2 && stats.maxOverlap<=1 && (open || stats.closingFrames>0),stats)
    if (action === 'open') {
      const topGap = await ev(`(() => {
        const firstTile = document.querySelector('.v3-sessionbar .wb-rail-list > .wb-tile')
        return firstTile ? firstTile.getBoundingClientRect().top - document.querySelector('.v3-head').getBoundingClientRect().bottom : null
      })()`)
      check('会话栏首张卡片贴齐顶栏下缘', topGap !== null && Math.abs(topGap) <= 1, { topGap })
      await shot('opened-light')
    }
  }
}
