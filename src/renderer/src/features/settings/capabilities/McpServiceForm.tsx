import type { ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import type { McpSettingsMutation, McpSettingsScope, McpSettingsSnapshot } from '../../../../../shared/mcp-settings'
import { PiMcpEditor } from './PiMcpEditor'

export function McpServiceForm({
  snapshot,
  initialScope,
  onSave,
  onCancel,
  busy
}: {
  snapshot: McpSettingsSnapshot
  initialScope: McpSettingsScope
  onSave(input: McpSettingsMutation): Promise<void>
  onCancel(): void
  busy: boolean
}): ReactElement {
  const { lang } = useI18n()
  const canChooseScope = Boolean(snapshot.project && snapshot.projectTrusted)
  const effectiveScope: McpSettingsScope = canChooseScope ? initialScope : 'global'

  return (
    <div className="border-border border-b bg-muted/20 px-4 py-3" data-friction-private="" data-testid="mcp-service-form">
      <PiMcpEditor
        lang={lang}
        mode="add"
        initialScope={effectiveScope}
        canChooseScope={canChooseScope}
        projectLabel={snapshot.project?.name}
        busy={busy}
        onCancel={onCancel}
        onSubmit={async ({ name, scope, config }) => {
          if (!config) return
          await onSave({
            action: 'add',
            scope,
            context: snapshot.context,
            revision: snapshot.revision,
            name,
            config
          })
        }}
      />
    </div>
  )
}
