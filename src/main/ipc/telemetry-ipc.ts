import { cleanFeedbackRequest, cleanRendererError, type TelemetryFeedbackResult } from '../../shared/telemetry'
import { captureRendererError, sendFeedback, telemetryAvailable } from '../telemetry'
import { feedbackLogPreview } from '../feedback-log'
import type { IpcRegistrar } from './registrar'

export function registerTelemetryIpc(ipc: IpcRegistrar): void {
  ipc.handle('yan:telemetry:status', async () => ({ available: telemetryAvailable() }))
  ipc.handle('yan:telemetry:feedbackLog', async () => feedbackLogPreview())
  ipc.handle('yan:telemetry:reportError', async (report: unknown) => {
    const clean = cleanRendererError(report)
    if (clean) captureRendererError(clean)
  })
  ipc.handle('yan:telemetry:feedback', async (request: unknown): Promise<TelemetryFeedbackResult> => {
    const clean = cleanFeedbackRequest(request)
    if (!clean) return { ok: false, reason: 'invalid' }
    return sendFeedback(clean)
  })
}
