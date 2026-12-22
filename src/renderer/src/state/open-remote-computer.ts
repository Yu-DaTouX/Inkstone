import type { RemoteComputerView } from '../../../shared/remote-control'
import { remoteSurface, useRightPanel } from './right-panel'
import { useStore } from './store'

export function openRemoteComputer(computer: Pick<RemoteComputerView, 'id' | 'computerName' | 'nickname'>): void {
  useRightPanel.getState().open(remoteSurface(computer.id, computer.nickname || computer.computerName))
  useStore.getState().closeSettings()
}
