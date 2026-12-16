import { useStore } from './store'
import { pollModelsUntilChanged } from './model-refresh-poll'

export function refreshModelsAfterRestart(): void {
  pollModelsUntilChanged(() => useStore.getState())
}
