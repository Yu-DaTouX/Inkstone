import type { CdpChannel } from './CdpChannel'

export const CURSOR_KINDS = ['click', 'type', 'read', 'scroll', 'open', 'think'] as const
export type CursorKind = (typeof CURSOR_KINDS)[number]

export const CURSOR_STYLE = [
  ':host{color-scheme:light dark}',
  '.cursor{position:fixed;left:0;top:0;pointer-events:none;opacity:0;transition-property:transform,opacity;transition-duration:0ms,180ms;transition-timing-function:cubic-bezier(.2,.8,.2,1),ease-out;will-change:transform}',
  '.cursor.on{opacity:1}',
  '.arrow{position:absolute;left:-4.9px;top:-4.8px;width:22px;height:24px;transform-origin:4.9px 4.8px;transition:transform 140ms cubic-bezier(.3,1.4,.5,1);filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.22)) drop-shadow(0 3px 6px rgba(0,0,0,.14))}',
  '.arrow svg{display:block;width:100%;height:100%;overflow:visible}',
  '.press .arrow{transform:scale(.86)}',
  '.badge{position:absolute;left:12px;top:16px;display:none;align-items:center;justify-content:center;width:30px;height:22px;border-radius:11px;background:rgba(255,255,255,.94);box-shadow:0 0 0 .5px rgba(0,0,0,.08),0 1px 2px rgba(0,0,0,.12),0 4px 10px rgba(0,0,0,.10)}',
  '.badge.left{left:auto;right:6px}',
  '.badge.up{top:-24px}',
  '.k-type .badge,.k-read .badge,.k-scroll .badge,.k-open .badge,.k-think .badge{display:flex}',
  '.ic{display:none;flex:none;width:16px;height:16px;overflow:visible;fill:none;stroke:#1d1d1f;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}',
  '.ic *{transform-box:fill-box;transform-origin:center}',
  '.k-type .kb,.k-read .doc,.k-scroll .wheel,.k-open .spin,.k-think .dots{display:block}',
  '.kb .k{fill:#1d1d1f;stroke:none;opacity:.4;animation:key 900ms ease-in-out infinite}',
  '.kb .k:nth-of-type(2){animation-delay:.3s}',
  '.kb .k:nth-of-type(3){animation-delay:.6s}',
  '.doc .l{opacity:.35;animation:scan 1.8s ease-in-out infinite}',
  '.doc .l:nth-of-type(2){animation-delay:.3s}',
  '.doc .l:nth-of-type(3){animation-delay:.6s}',
  '.wheel .w{animation:roll 1s ease-in-out infinite}',
  '.spin{animation:spin 900ms linear infinite}',
  '.spin .t{opacity:.18}',
  '.dots{display:none;stroke:none}',
  '.k-think .dots{display:block}',
  '.dots circle{fill:#1d1d1f;animation:think 1.2s ease-in-out infinite}',
  '.dots circle:nth-child(2){animation-delay:.15s}',
  '.dots circle:nth-child(3){animation-delay:.3s}',
  '.ripple{position:absolute;left:-16px;top:-16px;width:32px;height:32px;border-radius:50%;background:rgba(40,117,210,.22);box-shadow:inset 0 0 0 1.5px rgba(40,117,210,.55);opacity:0}',
  '.ripple.go{animation:ripple 520ms cubic-bezier(.2,.8,.2,1)}',
  '@keyframes ripple{from{transform:scale(.25);opacity:1}to{transform:scale(1.4);opacity:0}}',
  '@keyframes key{0%,100%{opacity:.4;transform:scale(.85)}25%{opacity:1;transform:scale(1.1)}}',
  '@keyframes scan{0%,55%,100%{opacity:.35}20%{opacity:1}}',
    '@keyframes roll{0%,100%{opacity:1;transform:translateY(0)}55%{opacity:.35;transform:translateY(2.2px)}}',
  '@keyframes spin{to{transform:rotate(360deg)}}',
  '@keyframes think{0%,60%,100%{opacity:.3;transform:translateY(0)}30%{opacity:1;transform:translateY(-2px)}}',
  '@media(prefers-reduced-motion:reduce){.cursor,.arrow{transition:none!important}.ripple.go,.kb .k,.doc .l,.wheel .w,.spin,.dots circle{animation:none}.kb .k,.doc .l,.dots circle{opacity:1}}'
].join('')

export const CURSOR_MARKUP = '<div class="cursor"><div class="ripple"></div><div class="arrow"><svg viewBox="0 0 22 24"><path d="M7.45 6.21Q4 2.6 4 7.6V17.2Q4 20.4 6.56 18.48L8.16 17.28Q9.6 16.2 11.4 16.2H14Q17 16.2 14.93 14.03Z" fill="#1d1d1f" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg></div><div class="badge"><svg class="ic kb" viewBox="0 0 16 16"><rect x="1.8" y="3.8" width="12.4" height="8.4" rx="2.6"/><circle class="k" cx="5.2" cy="7" r=".9"/><circle class="k" cx="8" cy="7" r=".9"/><circle class="k" cx="10.8" cy="7" r=".9"/><path d="M6 9.7h4"/></svg><svg class="ic doc" viewBox="0 0 16 16"><rect x="3.2" y="1.8" width="9.6" height="12.4" rx="2.4"/><path class="l" d="M5.9 5.6h4.2"/><path class="l" d="M5.9 8h4.2"/><path class="l" d="M5.9 10.4h2.6"/></svg><svg class="ic wheel" viewBox="0 0 16 16"><rect x="4.6" y="1.8" width="6.8" height="12.4" rx="3.4"/><path class="w" d="M8 4.6v2"/></svg><svg class="ic spin" viewBox="0 0 16 16"><circle class="t" cx="8" cy="8" r="5.6"/><path d="M8 2.4A5.6 5.6 0 0 1 13.6 8"/></svg><svg class="ic dots" viewBox="0 0 16 16"><circle cx="3.6" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="12.4" cy="8" r="1.5"/></svg></div></div>'

const cursorScript = (tap: boolean): string => `function(kind, point) {
  const style = ${JSON.stringify(CURSOR_STYLE)}
  const markup = ${JSON.stringify(CURSOR_MARKUP)}
  const tap = ${tap}
  const kinds = ${JSON.stringify(CURSOR_KINDS)}
  const key = '__inkstoneAgentCursor'
  let state = globalThis[key]
  const finish = (target) => {
    clearTimeout(target.timer)
    clearTimeout(target.pressTimer)
    target.host.remove()
    if (globalThis[key] === target) delete globalThis[key]
  }
  if (!kind) {
    if (state) finish(state)
    return
  }
  let fresh = false
  if (!state || !state.host.isConnected) {
    const host = document.createElement('div')
    host.setAttribute('data-inkstone-agent-cursor', '')
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;overflow:visible!important;background:transparent!important;pointer-events:none!important;z-index:2147483647!important'
    const root = host.attachShadow({ mode: 'closed' })
    root.innerHTML = '<style>' + style + '</style>' + markup
    document.documentElement.appendChild(host)
    try { host.setAttribute('popover', 'manual'); host.showPopover() } catch {}
    state = {
      host,
      cursor: root.querySelector('.cursor'),
      badge: root.querySelector('.badge'),
      ripple: root.querySelector('.ripple'),
      x: 24,
      y: 24
    }
    globalThis[key] = state
    fresh = true
  }
  const moved = !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
  let distance = 0
  if (moved) {
    const x = Math.max(0, Math.min(innerWidth - 1, point.x))
    const y = Math.max(0, Math.min(innerHeight - 1, point.y))
    distance = Math.hypot(x - state.x, y - state.y)
    state.x = x
    state.y = y
  }
  const duration = fresh ? 0 : Math.round(Math.min(420, 160 + distance * 0.35))
  state.cursor.style.transitionDuration = duration + 'ms,180ms'
  state.cursor.style.transform = 'translate(' + state.x + 'px,' + state.y + 'px)'
  for (const name of kinds) state.cursor.classList.toggle('k-' + name, name === kind)
  state.badge.classList.toggle('left', state.x > innerWidth - 80)
  state.badge.classList.toggle('up', state.y > innerHeight - 60)
  if (fresh) {
    void state.cursor.offsetWidth
    state.cursor.classList.add('on')
  } else {
    state.cursor.classList.add('on')
  }
  clearTimeout(state.pressTimer)
  state.cursor.classList.remove('press')
  if (moved && tap) {
    const current = state
    current.pressTimer = setTimeout(() => {
      current.cursor.classList.add('press')
      current.ripple.classList.remove('go')
      void current.ripple.offsetWidth
      current.ripple.classList.add('go')
      current.pressTimer = setTimeout(() => current.cursor.classList.remove('press'), 140)
    }, duration)
  }
  clearTimeout(state.timer)
  const current = state
  current.timer = setTimeout(() => {
    current.cursor.classList.remove('on')
    current.timer = setTimeout(() => finish(current), 220)
  }, 2400)
}`

export class AgentCursor {
  constructor(private readonly cdp: CdpChannel) {}

  async show(kind: CursorKind | '', point?: { x: number; y: number }): Promise<void> {
    try {
      const tree = await this.cdp.send<{ frameTree?: { frame?: { id?: string } } }>('Page.getFrameTree')
      const frameId = tree?.frameTree?.frame?.id
      if (!frameId) return
      const world = await this.cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: 'inkstone-agent-cursor' })
      await this.cdp.send('Runtime.evaluate', {
        contextId: world.executionContextId,
        expression: `(${cursorScript(kind === 'click')})(${JSON.stringify(kind)},${JSON.stringify(point ?? null)})`,
        returnByValue: true
      })
    } catch {}
  }

  hide(): Promise<void> { return this.show('') }
}
