import { useContext, type ComponentProps, type JSX } from 'react'
import { Button } from '../../ui'
import { Markdown } from './Markdown'
import { AutoTranslateScope } from './session-translate'
import { useSessionText } from './text'
import { useThinkingTranslation } from './thinking-translate'

type Props = ComponentProps<typeof Markdown>

export function TranslatedMarkdown(props: Props): JSX.Element {
  const on = useContext(AutoTranslateScope)
  return on && !props.live ? <AutoTranslated {...props} /> : <Markdown {...props} />
}

function AutoTranslated(props: Props): JSX.Element {
  const tt = useSessionText()
  const { showing, translated, phase, error, request } = useThinkingTranslation(props.text, true)
  if (showing && translated !== null) return <Markdown key="translated" {...props} text={translated} fresh={false} />
  return (
    <>
      <Markdown key="original" {...props} />
      {phase === 'failed' ? (
        <Button variant="ghost" size="micro" className="v3-translate-retry" tooltip={error} onPress={request} data-testid="v3-message-translate-retry">
          {tt('translateRetry')}
        </Button>
      ) : null}
    </>
  )
}
