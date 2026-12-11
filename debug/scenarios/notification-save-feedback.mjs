import { click, press } from '../lib/review-kit.mjs'

export const meta = { description: '通知设置保存失败时原值保留，相关行显示错误，重试后清掉' }

export default async function run({ cdp, check, waitFor, shot, sleep }) {
  const ev = cdp.evaluate
  const section = '[data-testid="v3-notifications-settings"]'
  const toggle = '[data-testid="v3-notif-system"] [role="switch"]'
  const toggleSystem = async () => {
    await ev(`document.querySelector('${toggle}').focus()`)
    await press(cdp, 'Space')
  }
  const volume = '[data-testid="v3-notif-volume"] [data-slot="slider-control"]'
  const output = '[data-setting-id="notifications-volume"] output'
  const error = (which) => `[data-setting-id="notifications-${which}"] [role="alert"]`
  const exists = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`
  await waitFor('!!s.settings && !!s.session')
  await ev(`(() => { const s=window.__yanStore.getState(); return s.patchSettings({ lang:'zh-CN', theme:'light', sound:{ ...s.settings.sound, enabled:true, notifications:false, volume:0.2 } }) })()`)
  await ev(`window.__yanStore.getState().setUiScale(1)`)
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 980, height: 760, deviceScaleFactor: 1, mobile: false })
  await ev(`window.__yanStore.getState().openSettings('notifications')`)
  await waitFor(exists(section))
  await sleep(450)
  await ev(`(() => {
    const st=window.__yanStore, save=st.getState().patchSettings, failures=new Set(['notifications','volume']);
    st.setState({patchSettings:async patch => {
      if (patch.sound) {
        const before=st.getState().settings.sound;
        for (const key of failures) if (patch.sound[key] !== before[key]) { failures.delete(key); throw new Error('Fixture: could not save ' + key) }
      }
      await save(patch);
    }})
  })()`)
  await toggleSystem()
  check('系统提醒写入失败只提示对应开关，原值不变', await ev(`${exists(error('system'))} && document.querySelectorAll('${section} [role="alert"]').length === 1 && document.querySelector('${toggle}').getAttribute('aria-checked') === 'false'`))
  await click(cdp, volume)
  check('音量失败退回已保存的 20%，在音量行提示', await ev(`${exists(error('volume'))} && document.querySelector('${output}').textContent === '20%'`))
  await shot('notifications-save-failure')
  await toggleSystem()
  await waitFor('s.settings.sound.notifications === true')
  check('重试开关成功只清除开关行错误', await ev(`!${exists(error('system'))} && ${exists(error('volume'))}`))
  await click(cdp, volume)
  await waitFor('s.settings.sound.volume !== 0.2')
  check('成功保存后音量行错误也清除', await ev(`!${exists(error('volume'))}`))
}
