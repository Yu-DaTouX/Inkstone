import { ProviderModelPicker } from '../../t3/components/chat/ProviderModelPicker'
import { useLetter, type useLetterModel } from './recap-letter'
import type { RecapText } from './recap-text'

interface LetterModelProps {
  source: ReturnType<typeof useLetterModel>
  text: RecapText
  open: boolean
  onOpenChange: (open: boolean) => void
  onSetup: () => void
}

export function LetterModel({ source: { adapter, instances, choice }, text, open, onOpenChange, onSetup }: LetterModelProps) {
  if (!choice) return null
  return (
    <ProviderModelPicker
      activeInstanceId={choice.provider}
      model={choice.model}
      instanceEntries={instances}
      modelOptionsByInstance={adapter.modelOptionsByInstance}
      favoriteKeys={adapter.favoriteKeys}
      triggerAriaLabel={text.model}
      open={open}
      onOpenChange={onOpenChange}
      onInstanceModelChange={(provider, model) => useLetter.setState({ picked: { provider, model } })}
      onToggleFavorite={adapter.toggleFavorite}
      onOpenProviderSetup={onSetup}
    />
  )
}
