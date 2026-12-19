import type { ReactElement } from 'react'
import { useT } from '../../i18n'
import { CloseChoiceArt, type CloseAction } from './CloseChoice'

const ACTIONS: readonly CloseAction[] = ['quit', 'tray']

export function CloseChoices({ value, onPick }: { value?: CloseAction; onPick: (action: CloseAction) => void }): ReactElement {
  const t = useT()
  return (
    <div className="cc-grid" role="radiogroup" aria-label={t('window.close.title')}>
      {ACTIONS.map((action) => (
        <button
          key={action}
          type="button"
          role="radio"
          aria-checked={value === action}
          className="cc-option"
          data-testid={`close-choice-${action}`}
          onClick={() => onPick(action)}
        >
          <CloseChoiceArt action={action} />
          <span className="cc-name">{t(action === 'quit' ? 'window.close.quit' : 'window.close.tray')}</span>
          <span className="cc-desc">{t(action === 'quit' ? 'window.close.quitDesc' : 'window.close.trayDesc')}</span>
        </button>
      ))}
    </div>
  )
}
