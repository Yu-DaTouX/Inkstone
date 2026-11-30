import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Button as RACButton, ColorArea, ColorField, ColorPicker as RACColorPicker, ColorSlider, ColorThumb, Dialog, DialogTrigger, Input, SliderTrack, parseColor, type Color } from 'react-aria-components'
import { cx } from './cx'
import { Popover } from './Popover'
import './ColorPicker.css'

export interface ColorWellProps {
  label: string
  value: string
  onChange?: (hex: string) => void
  onChangeEnd: (hex: string) => void
  className?: string
  testId?: string
}

function safeColor(hex: string): Color {
  try {
    return parseColor(hex).toFormat('hsb')
  } catch {
    return parseColor('#808080').toFormat('hsb')
  }
}

export function ColorWell({ label, value, onChange, onChangeEnd, className, testId }: ColorWellProps) {
  const [color, setColor] = useState(() => safeColor(value))
  const latest = useRef(value)
  const opened = useRef(value)
  useEffect(() => {
    if (latest.current.toUpperCase() === value.toUpperCase()) return
    latest.current = value
    setColor(safeColor(value))
  }, [value])
  const change = (next: Color): void => {
    setColor(next)
    const hex = next.toString('hex').toUpperCase()
    if (hex === latest.current.toUpperCase()) return
    latest.current = hex
    onChange?.(hex)
  }
  const toggle = (open: boolean): void => {
    if (open) {
      opened.current = value
      return
    }
    if (latest.current.toUpperCase() !== opened.current.toUpperCase()) onChangeEnd(latest.current.toUpperCase())
  }
  return (
    <DialogTrigger onOpenChange={toggle}>
      <RACButton aria-label={label} className={cx('ui-color-well', className)} data-testid={testId}>
        <span className="ui-color-well__chip" style={{ background: color.toString('hex') }} aria-hidden />
        <span className="ui-color-well__hex">{color.toString('hex').toUpperCase()}</span>
      </RACButton>
      <Popover variant="panel" placement="bottom end" className="ui-color-pop">
        <Dialog aria-label={label} className="ui-color-pop__body">
          <RACColorPicker value={color} onChange={change}>
            <ColorArea className="ui-color-area" colorSpace="hsb" xChannel="saturation" yChannel="brightness">
              <ColorThumb className="ui-color-thumb" />
            </ColorArea>
            <ColorSlider className="ui-color-hue" colorSpace="hsb" channel="hue" aria-label={label}>
              <SliderTrack className="ui-color-hue__track">
                <ColorThumb className="ui-color-thumb" />
              </SliderTrack>
            </ColorSlider>
            <ColorField className="ui-color-field" aria-label={label}>
              <Input className="ui-color-field__input" data-testid={testId ? `${testId}-hex` : undefined} />
            </ColorField>
          </RACColorPicker>
        </Dialog>
      </Popover>
    </DialogTrigger>
  )
}

export interface GradientChipProps {
  colors: readonly string[]
  className?: string
}

export function GradientChip({ colors, className }: GradientChipProps) {
  return <span className={cx('ui-gradient-chip', className)} style={{ '--chip-a': colors[0], '--chip-b': colors[1] ?? colors[0] } as CSSProperties} aria-hidden />
}
