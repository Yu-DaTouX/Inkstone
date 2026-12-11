import type { JSX } from 'react'
import { SlidersHorizontal } from '../../ui/icons'
import { Button as CossButton } from '../../ui-coss/button'
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger
} from '../../ui-coss/menu'
import {
  TERMINAL_CURSOR_STYLES,
  TERMINAL_FONT_SIZES,
  TERMINAL_LINE_HEIGHTS,
  TERMINAL_SCROLLBACKS,
  type TerminalViewSettings
} from './terminal-view'
import type { TerminalText } from './terminal-text'

export interface TerminalViewMenuProps {
  view: TerminalViewSettings
  text: TerminalText
  onChange: (patch: Partial<TerminalViewSettings>) => void
}

export function TerminalViewMenu({ view, text, onChange }: TerminalViewMenuProps): JSX.Element {
  const cursorLabel = {
    block: text.cursorBlock,
    bar: text.cursorBar,
    underline: text.cursorUnderline
  }
  const sub = (
    id: string,
    label: string,
    value: string,
    options: readonly (string | number)[],
    optionLabel: (option: string) => string,
    apply: (option: string) => void
  ): JSX.Element => (
    <MenuSub>
      <MenuSubTrigger id={id} label={label} trailingValue={optionLabel(value)}>
        {label}
      </MenuSubTrigger>
      <MenuSubPopup aria-label={label}>
        <MenuRadioGroup value={value} onValueChange={(next) => apply(String(next))}>
          {options.map((option) => (
            <MenuRadioItem key={String(option)} id={String(option)} value={String(option)} label={optionLabel(String(option))}>
              {optionLabel(String(option))}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  )
  return (
    <Menu>
      <MenuTrigger
        render={<CossButton variant="ghost" size="icon-2xs" aria-label={text.viewMenu} title={text.viewMenu} data-testid="terminal-view-menu" />}
      >
        <SlidersHorizontal size={14} aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" aria-label={text.viewMenu}>
        {sub('font-size', text.fontSize, String(view.fontSize), TERMINAL_FONT_SIZES, String, (v) => onChange({ fontSize: Number(v) }))}
        {sub('line-height', text.lineHeight, String(view.lineHeight), TERMINAL_LINE_HEIGHTS, String, (v) => onChange({ lineHeight: Number(v) }))}
        {sub('cursor-style', text.cursorStyle, view.cursorStyle, TERMINAL_CURSOR_STYLES, (v) => cursorLabel[v as TerminalViewSettings['cursorStyle']], (v) =>
          onChange({ cursorStyle: v as TerminalViewSettings['cursorStyle'] })
        )}
        <MenuCheckboxItem id="cursor-blink" label={text.cursorBlink} checked={view.cursorBlink} onCheckedChange={(next) => onChange({ cursorBlink: next })}>
          {text.cursorBlink}
        </MenuCheckboxItem>
        {sub('scrollback', text.scrollback, String(view.scrollback), TERMINAL_SCROLLBACKS, (v) => text.lines(Number(v)), (v) => onChange({ scrollback: Number(v) }))}
      </MenuPopup>
    </Menu>
  )
}
