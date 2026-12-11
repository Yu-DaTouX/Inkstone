import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, Search } from '../../ui/icons'
import { InputGroup, InputGroupAddon, InputGroupInput, Notice, TextField } from '../../ui'
import { useStore } from '../../state/store'
import { Button as CossButton } from '../../ui-coss/button'
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from '../../ui-coss/menu'
import { FormDialog, FormDialogBody, FormDialogFooter, FormField } from '../../ui-coss/form-dialogs'
import { SEARCH_ENGINE_PRESETS, isSearchTemplate, searchEnginePreset } from '../../../../shared/browser-navigation'
import type { BrowserText } from './browser-text'

const CUSTOM_KEY = '__custom'

interface BrowserStartPageProps {
  tabId: string | undefined
  text: BrowserText
  onSubmit: (value: string) => void
}

function customEngineLabel(template: string): string {
  try {
    return new URL(template.replace(/%s/g, 'q')).hostname.replace(/^www\./, '')
  } catch {
    return template
  }
}

export function BrowserStartPage({ tabId, text, onSubmit }: BrowserStartPageProps): ReactElement {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const engine = useStore((s) => s.settings?.browserSearchEngine)
  const patchSettings = useStore((s) => s.patchSettings)
  const preset = searchEnginePreset(engine)
  const engineLabel = preset ? preset.name : customEngineLabel(engine ?? '')
  const [customOpen, setCustomOpen] = useState(false)

  useEffect(() => {
    setValue('')
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [tabId])

  return (
    <div className="v3-browser-start" data-testid="browser-start-page">
      <form
        className="v3-browser-start__form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          if (value.trim()) onSubmit(value)
        }}
      >
        <TextField className="v3-browser-start__field" aria-label={text.startAddress} value={value} onChange={setValue}>
          <InputGroup>
            <InputGroupAddon align="start">
              <Search size={16} aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              ref={inputRef}
              placeholder={text.startAddress}
              aria-label={text.startAddress}
              data-testid="browser-start-address"
              spellCheck={false}
              autoComplete="off"
            />
            <InputGroupAddon align="end">
              <Menu>
                <MenuTrigger
                  render={<CossButton variant="ghost" size="2xs" aria-label={`${text.searchEngine}: ${engineLabel}`} data-testid="browser-start-engine" />}
                >
                  <span>{engineLabel}</span>
                  <ChevronDown size={12} className="size-3" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end" aria-label={text.searchEngine}>
                  <MenuRadioGroup
                    value={preset ? preset.id : CUSTOM_KEY}
                    onValueChange={(key) => {
                      if (key !== CUSTOM_KEY) void patchSettings({ browserSearchEngine: String(key) })
                    }}
                  >
                    {SEARCH_ENGINE_PRESETS.map((item) => (
                      <MenuRadioItem key={item.id} id={item.id} value={item.id} label={item.name} data-testid={`browser-start-engine-${item.id}`}>
                        {item.name}
                      </MenuRadioItem>
                    ))}
                    <MenuSeparator />
                    <MenuRadioItem
                      id={CUSTOM_KEY}
                      value={CUSTOM_KEY}
                      label={text.searchEngineCustom}
                      data-testid="browser-start-engine-custom"
                      onClick={() => setCustomOpen(true)}
                    >
                      {preset ? text.searchEngineCustom : engineLabel}
                    </MenuRadioItem>
                  </MenuRadioGroup>
                </MenuPopup>
              </Menu>
            </InputGroupAddon>
          </InputGroup>
        </TextField>
      </form>
      <CustomEngineDialog
        isOpen={customOpen}
        initial={preset ? '' : engine ?? ''}
        text={text}
        onClose={() => setCustomOpen(false)}
        onSave={(template) => {
          void patchSettings({ browserSearchEngine: template })
          setCustomOpen(false)
        }}
      />
    </div>
  )
}

function CustomEngineDialog({
  isOpen,
  initial,
  text,
  onClose,
  onSave
}: {
  isOpen: boolean
  initial: string
  text: BrowserText
  onClose: () => void
  onSave: (template: string) => void
}): ReactElement | null {
  const [draft, setDraft] = useState(initial)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setDraft(initial)
    setInvalid(false)
  }, [isOpen, initial])

  const submit = (): void => {
    const template = draft.trim()
    if (!isSearchTemplate(template)) {
      setInvalid(true)
      return
    }
    onSave(template)
  }

  if (!isOpen) return null
  return (
    <FormDialog title={text.searchEngine} onClose={onClose} dismissible testId="browser-start-engine-dialog">
      <FormDialogBody>
        <FormField
          label={text.searchEngineCustomLabel}
          value={draft}
          onChange={(next) => {
            setDraft(next)
            setInvalid(false)
          }}
          placeholder="https://example.com/search?q=%s"
          mono
          autoFocus
          onEnter={submit}
          data-testid="browser-start-engine-input"
        />
        {invalid ? (
          <Notice tone="fail" compact data-testid="browser-start-engine-invalid">
            {text.searchEngineInvalid}
          </Notice>
        ) : null}
      </FormDialogBody>
      <FormDialogFooter>
        <CossButton variant="ghost" onClick={onClose}>
          {text.cancel}
        </CossButton>
        <CossButton disabled={!draft.trim()} onClick={submit} data-testid="browser-start-engine-save">
          {text.save}
        </CossButton>
      </FormDialogFooter>
    </FormDialog>
  )
}
