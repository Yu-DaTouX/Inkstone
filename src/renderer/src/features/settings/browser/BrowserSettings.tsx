import { useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { TextField } from '../../../ui'
import { isSearchTemplate, searchEnginePreset, SEARCH_ENGINE_PRESETS } from '../../../../../shared/browser-navigation'
import { Segmented, SettingsGroup, SettingsReveal, SettingsRow } from '../root/controls'

const CUSTOM = 'custom'

const TEXT = {
  'zh-CN': {
    section: '浏览器',
    group: '搜索',
    engine: '搜索引擎',
    engineDesc: '内置浏览器地址栏输入的不是网址时，用它搜索。',
    custom: '自定义',
    template: '搜索网址',
    templateDesc: '用 %s 代表搜索词，例如 https://kagi.com/search?q=%s',
    templateInvalid: '需要 http(s) 网址，且包含 %s'
  },
  'en-US': {
    section: 'Browser',
    group: 'Search',
    engine: 'Search engine',
    engineDesc: 'Used when the built-in browser address bar gets text that is not a URL.',
    custom: 'Custom',
    template: 'Search URL',
    templateDesc: 'Use %s for the query, e.g. https://kagi.com/search?q=%s',
    templateInvalid: 'Needs an http(s) URL containing %s'
  }
} as const

export function BrowserSettings(): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const engine = useStore((s) => s.settings?.browserSearchEngine)
  const patchSettings = useStore((s) => s.patchSettings)
  const preset = searchEnginePreset(engine)
  const [customOpen, setCustomOpen] = useState(false)
  const choice = preset && !customOpen ? preset.id : CUSTOM
  const savedTemplate = preset ? '' : engine ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? savedTemplate
  const valid = shown.trim() === '' || isSearchTemplate(shown.trim())

  const commit = (): void => {
    if (draft === null) return
    const next = draft.trim()
    if (!next || !isSearchTemplate(next)) return
    setDraft(null)
    if (next !== savedTemplate) void patchSettings({ browserSearchEngine: next }).catch(() => undefined)
  }

  return (
    <section className="settings-section" aria-label={text.section} data-testid="v3-browser-settings">
      <SettingsGroup title={text.group}>
        <SettingsRow settingId="browser-search-engine" label={text.engine} description={text.engineDesc}>
          <Segmented
            label={text.engine}
            value={choice}
            options={[
              ...SEARCH_ENGINE_PRESETS.map((item) => ({ value: item.id, label: item.name, testId: `v3-browser-engine-${item.id}` })),
              { value: CUSTOM, label: text.custom, testId: 'v3-browser-engine-custom' }
            ]}
            onChange={(value) => {
              if (value === CUSTOM) {
                setCustomOpen(true)
                return
              }
              setCustomOpen(false)
              setDraft(null)
              void patchSettings({ browserSearchEngine: value }).catch(() => undefined)
            }}
          />
        </SettingsRow>
        <SettingsReveal open={choice === CUSTOM}>
          <SettingsRow
            nested
            settingId="browser-search-engine-custom"
            label={text.template}
            description={valid ? text.templateDesc : <span className="settings-row__desc--error">{text.templateInvalid}</span>}
          >
            <TextField
              aria-label={text.template}
              value={shown}
              placeholder="https://example.com/search?q=%s"
              maxLength={512}
              onChange={setDraft}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) event.target.blur()
              }}
              data-testid="v3-browser-engine-template"
            />
          </SettingsRow>
        </SettingsReveal>
      </SettingsGroup>
    </section>
  )
}
