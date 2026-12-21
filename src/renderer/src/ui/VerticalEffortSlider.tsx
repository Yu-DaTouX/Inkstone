import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { Slider } from '@base-ui/react/slider'
import { useEffortSlider, type EffortSliderProps } from './useEffortSlider'
import { createIndicatorFlip, type IndicatorFlip } from '../ui-coss/indicator-flip'
import './VerticalEffortSlider.css'

export function VerticalEffortSlider(props: EffortSliderProps) {
  const { levels, disabled } = props
  const { current, index, last, description, trackRef, canvasRef, probeRef, inputRef, setHovered, previewIndex, commitIndex, chooseLevel } = useEffortSlider(props, true)
  const thumbRef = useRef<HTMLDivElement>(null)
  const flip = useRef<IndicatorFlip | null>(null)
  // Base UI 用 bottom 定位滑块：位置一次到位，再用 transform 从旧位置滑过去；拖动中跟手不补
  useLayoutEffect(() => {
    const el = thumbRef.current
    if (!el) return
    flip.current ??= createIndicatorFlip()
    if (el.hasAttribute('data-dragging')) flip.current.place(el)
    else flip.current.update(el, { resize: false })
  }, [index])
  useLayoutEffect(() => () => flip.current?.dispose(), [])

  return (
    <div
      className="ui-veffort"
      data-disabled={disabled ? 'true' : undefined}
      style={
        {
          '--veffort-count': levels.length,
          '--veffort-tone': `var(--think-${current}, var(--fg3))`
        } as CSSProperties
      }
    >
      <div className="ui-veffort__title">{props.title ?? props.label}</div>
      <div className="ui-veffort__body">
        <Slider.Root
          orientation="vertical"
          min={0}
          max={last}
          step={1}
          value={index}
          disabled={disabled}
          className="ui-veffort__slider"
          onValueChange={(next) => previewIndex(next)}
          onValueCommitted={(next) => commitIndex(next)}
        >
          <span ref={probeRef} className="ui-veffort__probe" aria-hidden="true" />
          <Slider.Control ref={trackRef} className="ui-veffort__track" data-composer-effort-slider="true">
            <canvas ref={canvasRef} className="ui-veffort__field" aria-hidden="true" />
            <Slider.Thumb
              ref={thumbRef}
              index={0}
              inputRef={inputRef}
              aria-label={props.label}
              getAriaValueText={() => props.labelOf(current)}
              className="ui-veffort__thumb"
            />
          </Slider.Control>
        </Slider.Root>
        <div className="ui-veffort__stops" onPointerLeave={() => setHovered(null)}>
          {levels
            .map((level, i) => ({ level, i }))
            .reverse()
            .map(({ level, i }) => (
              <button
                key={level}
                type="button"
                tabIndex={-1}
                disabled={disabled}
                className="ui-veffort__stop"
                data-level={level}
                data-stop-state={i === index ? 'current' : i < index ? 'below' : 'above'}
                style={{ '--stop-tone': `var(--think-${level}, var(--fg3))` } as CSSProperties}
                onPointerEnter={() => setHovered(level)}
                onClick={() => chooseLevel(level)}
              >
                {props.labelOf(level)}
              </button>
            ))}
        </div>
      </div>
      {description ? (
        <p className="ui-veffort__hint" data-testid="effort-description">
          {description}
        </p>
      ) : null}
    </div>
  )
}
