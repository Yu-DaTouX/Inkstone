import type { CSSProperties } from 'react'
import { SliderThumb, SliderTrack } from 'react-aria-components'
import { Slider } from './Slider'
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
      <Slider
        aria-label={props.label}
        minValue={0}
        maxValue={last}
        step={1}
        value={index}
        isDisabled={disabled}
        onChange={previewIndex}
        onChangeEnd={commitIndex}
      >
        <div className="ui-slider__row">
          <span ref={probeRef} className="ui-fluid-effort__probe" aria-hidden="true" />
          <SliderTrack ref={trackRef} className="ui-slider__track ui-fluid-effort__track" data-composer-effort-slider="true">
            <canvas ref={canvasRef} className="ui-fluid-effort__field" aria-hidden="true" />
            <SliderThumb
              index={0}
              inputRef={inputRef}
              aria-label={props.label}
              className="ui-slider__thumb ui-fluid-effort__thumb"
            />
          </SliderTrack>
        </div>
      </Slider>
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
