import type { CSSProperties } from 'react'
import { Slider } from '@base-ui/react/slider'
import { FlipText } from './FlipText'
import { useEffortSlider, type EffortSliderProps } from './useEffortSlider'
import './FluidEffortSlider.css'

export function FluidEffortSlider(props: EffortSliderProps) {
  const { levels, disabled } = props
  const { current, shown, hovered, index, last, description, trackRef, canvasRef, probeRef, inputRef, setHovered, previewIndex, commitIndex, chooseLevel } = useEffortSlider(props)
  const shownIndex = Math.max(0, levels.indexOf(shown))

  return (
    <div
      className="ui-fluid-effort"
      data-previewing={hovered !== null && hovered !== current ? 'true' : undefined}
      style={{ '--fluid-tone': `var(--think-${current}, var(--fg3))`, '--fluid-shown': `var(--think-${shown}, var(--fg3))` } as CSSProperties}
    >
      <div className="ui-fluid-effort__head">
        <span className="ui-fluid-effort__title">{props.title ?? props.label}</span>
        <span className="ui-fluid-effort__value" aria-live="polite">
          <FlipText text={props.labelOf(shown)} position={shownIndex} />
        </span>
      </div>
      <Slider.Root
        className="ui-fluid-effort__slider"
        min={0}
        max={last}
        step={1}
        value={index}
        disabled={disabled}
        onValueChange={(next) => previewIndex(next)}
        onValueCommitted={(next) => commitIndex(next)}
      >
        <span ref={probeRef} className="ui-fluid-effort__probe" aria-hidden="true" />
        <Slider.Control ref={trackRef} className="ui-fluid-effort__track" data-composer-effort-slider="true">
          <canvas ref={canvasRef} className="ui-fluid-effort__field" aria-hidden="true" />
          <Slider.Thumb
            index={0}
            inputRef={inputRef}
            aria-label={props.label}
            getAriaValueText={() => props.labelOf(current)}
            className="ui-fluid-effort__thumb"
          />
        </Slider.Control>
      </Slider.Root>
      <div className="ui-fluid-effort__stops" onPointerLeave={() => setHovered(null)}>
        {levels.map((level, i) => (
          <button
            key={level}
            type="button"
            tabIndex={-1}
            disabled={disabled}
            className="ui-fluid-effort__stop"
            data-stop-state={i === index ? 'current' : i < index ? 'below' : 'above'}
            data-level={level}
            aria-label={props.labelOf(level)}
            style={{ left: `${(i / last) * 100}%`, '--stop-tone': `var(--think-${level}, var(--fg3))` } as CSSProperties}
            onPointerEnter={() => setHovered(level)}
            onClick={() => chooseLevel(level)}
          />
        ))}
      </div>
      {description ? (
        <p className="ui-fluid-effort__hint" data-testid="effort-description">
          {description}
        </p>
      ) : null}
    </div>
  )
}
