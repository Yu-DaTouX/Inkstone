import type { CSSProperties } from 'react'
import { Slider, SliderThumb, SliderTrack } from 'react-aria-components'
import { useEffortSlider, type EffortSliderProps } from './useEffortSlider'
import './VerticalEffortSlider.css'

export function VerticalEffortSlider(props: EffortSliderProps) {
  const { levels, disabled } = props
  const { current, index, last, description, trackRef, canvasRef, probeRef, inputRef, setHovered, previewIndex, commitIndex, chooseLevel } = useEffortSlider(props, true)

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
        <Slider
          aria-label={props.label}
          orientation="vertical"
          minValue={0}
          maxValue={last}
          step={1}
          value={index}
          isDisabled={disabled}
          className="ui-veffort__slider"
          onChange={previewIndex}
          onChangeEnd={commitIndex}
        >
          <span ref={probeRef} className="ui-veffort__probe" aria-hidden="true" />
          <SliderTrack ref={trackRef} className="ui-veffort__track" data-composer-effort-slider="true">
            <canvas ref={canvasRef} className="ui-veffort__field" aria-hidden="true" />
            <SliderThumb index={0} inputRef={inputRef} aria-label={props.label} className="ui-veffort__thumb" />
          </SliderTrack>
        </Slider>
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
