import { app, BrowserWindow, dialog, nativeTheme } from 'electron'
import { escapeHtml } from '../shared/escape'
import { MIN_PASSWORD_LENGTH, type CredentialLock } from './portable-credential-lock'

type Mode = 'setup' | 'unlock'
type Answer = { action: 'submit' | 'forgot' | 'quit' | 'skip'; password?: string; confirm?: string }

interface UnlockText {
  setupTitle: string
  setupHint: string
  unlockTitle: string
  unlockHint: string
  password: string
  confirm: string
  setupButton: string
  unlockButton: string
  forgot: string
  quit: string
  skip: string
  skipNote: string
  laterTitle: string
  laterButton: string
  laterHint: string
  tooShort: string
  mismatch: string
  wrong: string
  damaged: string
  working: string
  forgotTitle: string
  forgotMessage: string
  forgotDetail: string
  forgotConfirm: string
  cancel: string
}

const ZH: UnlockText = {
  setupTitle: '为便携版设置密码',
  setupHint: `便携版会用这个密码加密 API 密钥、登录账号和手机配对信息，别人拿到 U 盘也读不出来。以后每次打开都要输入。密码至少 ${MIN_PASSWORD_LENGTH} 位。忘记密码就找不回这些凭据，只能重新填写。`,
  unlockTitle: '输入便携版密码',
  unlockHint: '输入密码解锁 API 密钥、登录账号和手机配对信息。',
  password: '密码',
  confirm: '再输一次',
  setupButton: '设置并继续',
  unlockButton: '解锁',
  forgot: '忘记密码…',
  quit: '退出',
  skip: '先不设密码',
  skipNote: '不设：凭据明文存放，拿到 U 盘就能读；可在 设置 → 权限 补设。',
  laterTitle: '设置便携版密码',
  laterButton: '设置密码',
  laterHint: `设好后会立即开始加密 API 密钥、登录账号和手机配对，以后每次打开都要输入。密码至少 ${MIN_PASSWORD_LENGTH} 位，忘记就只能重新填写这些凭据。`,
  tooShort: `密码至少 ${MIN_PASSWORD_LENGTH} 位`,
  mismatch: '两次输入的密码不一样',
  wrong: '密码不对',
  damaged: '密码锁文件已损坏，可以点「忘记密码」重新设置',
  working: '正在处理…',
  forgotTitle: '忘记便携版密码',
  forgotMessage: '加密的凭据没法找回。',
  forgotDetail: '重设密码会把用旧密码加密的凭据文件改名移到一边（不删除，想起旧密码还能换回来），然后设新密码。之后需要重新填写 API 密钥、重新登录账号、重新配对手机。',
  forgotConfirm: '重设密码',
  cancel: '取消'
}

const EN: UnlockText = {
  setupTitle: 'Set a password for portable mode',
  setupHint: `Portable mode encrypts your API keys, signed-in accounts and phone pairing with this password, so someone holding the drive cannot read them. You will enter it each time you open Inkstone. Use at least ${MIN_PASSWORD_LENGTH} characters. If you forget it, these credentials cannot be recovered and you will need to enter them again.`,
  unlockTitle: 'Enter your portable password',
  unlockHint: 'Enter your password to unlock API keys, signed-in accounts and phone pairing.',
  password: 'Password',
  confirm: 'Repeat password',
  setupButton: 'Set and continue',
  unlockButton: 'Unlock',
  forgot: 'Forgot password…',
  quit: 'Quit',
  skip: 'Not now',
  skipNote: 'Skipping stores credentials in plain text; set one later in Settings → Permissions.',
  laterTitle: 'Set a portable password',
  laterButton: 'Set password',
  laterHint: `Inkstone will start encrypting your API keys, signed-in accounts and phone pairing. Enter the password each time you open Inkstone. Use at least ${MIN_PASSWORD_LENGTH} characters; if you forget it, you will need to enter these credentials again.`,
  tooShort: `Use at least ${MIN_PASSWORD_LENGTH} characters`,
  mismatch: 'The passwords do not match',
  wrong: 'Wrong password',
  damaged: 'The password lock file is damaged. Use "Forgot password" to set a new one',
  working: 'Working…',
  forgotTitle: 'Forgot portable password',
  forgotMessage: 'Encrypted credentials cannot be recovered.',
  forgotDetail: 'Resetting moves the credential files encrypted with the old password aside (they are not deleted, so you can switch back if you remember it) and sets a new password. You will then need to enter API keys again, sign in to accounts again and pair your phone again.',
  forgotConfirm: 'Reset password',
  cancel: 'Cancel'
}

function page(text: UnlockText, dark: boolean): string {
  const t = (key: keyof UnlockText): string => escapeHtml(text[key])
  const labels = JSON.stringify({
    setupTitle: text.setupTitle, setupHint: text.setupHint, unlockTitle: text.unlockTitle, unlockHint: text.unlockHint,
    setupButton: text.setupButton, unlockButton: text.unlockButton, tooShort: text.tooShort, mismatch: text.mismatch, working: text.working,
    laterTitle: text.laterTitle, laterHint: text.laterHint, laterButton: text.laterButton, quit: text.quit, cancel: text.cancel
  }).replace(/</g, '\\u003c')
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>inkstone-unlock</title>
<style>
:root{color-scheme:${dark ? 'dark' : 'light'}}
body{margin:0;padding:24px 28px;font:14px/1.6 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;background:${dark ? '#1f1f1f' : '#fafafa'};color:${dark ? '#eee' : '#222'}}
h1{font-size:17px;margin:0 0 8px}
p{margin:0 0 16px;color:${dark ? '#bbb' : '#555'}}
label{display:block;margin:0 0 10px}
input{box-sizing:border-box;width:100%;margin-top:4px;padding:7px 9px;font:inherit;border:1px solid ${dark ? '#555' : '#bbb'};border-radius:6px;background:${dark ? '#2a2a2a' : '#fff'};color:inherit}
.row{display:flex;gap:8px;align-items:center;margin-top:14px}
.spacer{flex:1}
button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid ${dark ? '#555' : '#bbb'};background:${dark ? '#333' : '#fff'};color:inherit;cursor:pointer}
button.primary{background:#3b6fd8;border-color:#3b6fd8;color:#fff}
button.link{border:none;background:none;padding:6px 0;color:${dark ? '#8ab4ff' : '#2a5bc7'}}
.error{min-height:20px;margin-top:8px;color:#d64545}
.note{margin:10px 0 0;font-size:12px;line-height:1.5;color:${dark ? '#999' : '#777'}}
</style></head><body>
<form id="form" autocomplete="off">
<h1 id="title"></h1><p id="hint"></p>
<label>${t('password')}<input id="password" type="password" autofocus></label>
<label id="confirmRow">${t('confirm')}<input id="confirm" type="password"></label>
<div class="error" id="error" role="alert"></div>
<div class="row"><button type="button" class="link" id="forgot">${t('forgot')}</button><button type="button" class="link" id="skip">${t('skip')}</button><span class="spacer"></span>
<button type="button" id="quit"></button><button type="submit" class="primary" id="submit"></button></div>
<p class="note" id="skipNote">${t('skipNote')}</p>
</form>
<script>
const L = ${labels}
const $ = (id) => document.getElementById(id)
let seq = 0
let busy = false
function send(answer) {
  window.__inkstoneAnswer = answer
  document.title = 'inkstone-answer-' + (++seq)
}
function setBusy(on) {
  busy = on
  for (const id of ['password', 'confirm', 'submit', 'forgot', 'skip', 'quit']) $(id).disabled = on
  if (on) $('error').textContent = L.working
}
window.__inkstoneShow = (state) => {
  const setup = state.mode === 'setup'
  const later = state.later === true
  $('title').textContent = later ? L.laterTitle : setup ? L.setupTitle : L.unlockTitle
  $('hint').textContent = later ? L.laterHint : setup ? L.setupHint : L.unlockHint
  $('confirmRow').style.display = setup ? '' : 'none'
  $('forgot').style.display = setup ? 'none' : ''
  $('skip').style.display = setup && !later ? '' : 'none'
  $('skipNote').style.display = setup && !later ? '' : 'none'
  $('quit').textContent = later ? L.cancel : L.quit
  $('submit').textContent = later ? L.laterButton : setup ? L.setupButton : L.unlockButton
  setBusy(false)
  $('error').textContent = state.error || ''
  if (state.clear) { $('password').value = ''; $('confirm').value = '' }
  $('password').focus()
  window.__inkstoneMode = state.mode
}
$('form').addEventListener('submit', (event) => {
  event.preventDefault()
  if (busy) return
  const password = $('password').value
  const confirm = $('confirm').value
  if (window.__inkstoneMode === 'setup') {
    if (password.length < ${MIN_PASSWORD_LENGTH}) { $('error').textContent = L.tooShort; return }
    if (password !== confirm) { $('error').textContent = L.mismatch; return }
  }
  setBusy(true)
  send({ action: 'submit', password, confirm })
})
$('forgot').addEventListener('click', () => { if (!busy) send({ action: 'forgot' }) })
$('skip').addEventListener('click', () => { if (!busy) send({ action: 'skip' }) })
$('quit').addEventListener('click', () => send({ action: 'quit' }))
</script></body></html>`
}

export type UnlockOutcome = { ok: true; dispose: () => void } | { ok: false }

// 便携版启动时先解锁凭据：第一次要求设密码（可先不设，凭据按明文存），以后每次输密码。关掉窗口或点退出返回 ok: false，调用方退出砚。
// 解锁后窗口先藏起来，等主窗口建好再 dispose：没有窗口时关掉它会触发 window-all-closed 直接退出。
export async function unlockPortableCredentials(lock: CredentialLock, forget: () => Promise<string[]>): Promise<UnlockOutcome> {
  if (lock.isUnlocked() || lock.isSkipped()) return { ok: true, dispose: () => undefined }
  return passwordWindow(lock, { forget })
}

// 首启跳过后在设置里补设：只有设密码一种模式，密码不经过渲染进程。关掉或取消返回 false
export async function setPortablePasswordLater(lock: CredentialLock, parent?: BrowserWindow | null): Promise<boolean> {
  if (lock.isUnlocked() || (await lock.exists())) return false
  const outcome = await passwordWindow(lock, { later: true, parent })
  if (outcome.ok) outcome.dispose()
  return outcome.ok
}

// 首启设密码多一行「先不设」的后果说明
function windowHeight(mode: Mode, later: boolean): number {
  return mode === 'setup' && !later ? 430 : 400
}

async function passwordWindow(
  lock: CredentialLock,
  options: { forget?: () => Promise<string[]>; later?: boolean; parent?: BrowserWindow | null }
): Promise<UnlockOutcome> {
  const later = options.later === true
  const text = app.getLocale().toLowerCase().startsWith('zh') ? ZH : EN
  let mode: Mode = (await lock.exists()) ? 'unlock' : 'setup'
  if (later && mode !== 'setup') return { ok: false }
  const parent = options.parent && !options.parent.isDestroyed() ? options.parent : undefined
  const win = new BrowserWindow({
    width: 460,
    height: windowHeight(mode, later),
    parent,
    modal: !!parent,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    title: later ? text.laterTitle : mode === 'setup' ? text.setupTitle : text.unlockTitle,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#fafafa',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, devTools: false }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  return new Promise<UnlockOutcome>((resolve, reject) => {
    let settled = false
    let handling = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (ok) {
        if (!win.isDestroyed()) win.hide()
        resolve({ ok: true, dispose: () => { if (!win.isDestroyed()) win.destroy() } })
        return
      }
      resolve({ ok: false })
      if (!win.isDestroyed()) win.destroy()
    }
    const show = async (state: { mode: Mode; error?: string; clear?: boolean }): Promise<void> => {
      if (win.isDestroyed()) return
      win.setTitle(later ? text.laterTitle : state.mode === 'setup' ? text.setupTitle : text.unlockTitle)
      win.setSize(460, windowHeight(state.mode, later))
      await win.webContents.executeJavaScript(`window.__inkstoneShow(${JSON.stringify({ ...state, later })})`).catch(() => undefined)
    }
    const handle = async (answer: Answer): Promise<void> => {
      if (answer.action === 'quit') return finish(false)
      if (answer.action === 'skip') {
        if (later || mode !== 'setup') return show({ mode })
        await lock.skip()
        return finish(true)
      }
      if (answer.action === 'forgot') {
        if (later || !options.forget) return show({ mode })
        const choice = await dialog.showMessageBox(win, {
          type: 'warning',
          title: text.forgotTitle,
          message: text.forgotMessage,
          detail: text.forgotDetail,
          buttons: [text.forgotConfirm, text.cancel],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        })
        if (choice.response !== 0) return show({ mode })
        await options.forget()
        mode = 'setup'
        return show({ mode, clear: true })
      }
      const password = typeof answer.password === 'string' ? answer.password : ''
      if (mode === 'setup') {
        if (password.length < MIN_PASSWORD_LENGTH) return show({ mode, error: text.tooShort })
        if (password !== answer.confirm) return show({ mode, error: text.mismatch })
        await lock.setup(password)
        return finish(true)
      }
      const result = await lock.unlock(password)
      if (result.ok) return finish(true)
      return show({ mode, error: result.reason === 'wrong-password' ? text.wrong : text.damaged, clear: true })
    }
    win.on('page-title-updated', (event, title) => {
      event.preventDefault()
      if (!title.startsWith('inkstone-answer-') || handling || settled) return
      handling = true
      void win.webContents.executeJavaScript('(() => { const a = window.__inkstoneAnswer; window.__inkstoneAnswer = null; return a })()')
        .then((answer: Answer | null) => (answer && typeof answer === 'object' ? handle(answer) : undefined))
        .catch((error: unknown) => {
          if (win.isDestroyed()) return reject(error)
          return show({ mode, error: error instanceof Error ? error.message : String(error) })
        })
        .finally(() => {
          handling = false
          if (win.isDestroyed()) finish(false)
        })
    })
    // 提交开始后只认主进程的结果。即使父窗口强制销毁了对话框，也要等设锁完成再交给调用方迁移。
    win.on('close', (event) => {
      if (handling && !settled) event.preventDefault()
    })
    win.on('closed', () => {
      if (!handling) finish(false)
    })
    win.once('ready-to-show', () => {
      void show({ mode }).then(() => {
        if (!win.isDestroyed()) win.show()
      })
    })
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(text, nativeTheme.shouldUseDarkColors))}`).catch(() => {
      if (!handling) finish(false)
    })
  })
}
