import { openPanelTool } from '../workbench/panel-actions'
import { requestTerminalTab } from '../terminal/terminal-requests'
import { startFolderTerminal } from './files-menu'

export function canOpenTerminal(): boolean {
  return typeof window !== 'undefined' && typeof window.yan?.terminal?.start === 'function'
}

export async function openFolderInTerminal(ownerKey: string, abs: string): Promise<boolean> {
  const terminal = window.yan?.terminal
  if (!terminal) return false
  const id = await startFolderTerminal(terminal, ownerKey, abs)
  if (!id) return false
  openPanelTool('terminal')
  requestTerminalTab({ ownerKey, terminalId: id })
  return true
}
