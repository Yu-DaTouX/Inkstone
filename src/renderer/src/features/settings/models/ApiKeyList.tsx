import { useState, type ReactElement } from 'react'
import type { ApiKeyView } from '../../../../../shared/api-keys'
import { useT } from '../../../i18n'
import { Button } from '../coss/kit'
import { CredentialList, CredentialRename, CredentialRow, CredentialRowActions } from './credential-list'
import { useModelsText } from './models-text'

interface ApiKeyListProps {
  provider: string
  keys: ApiKeyView[]
  disabled?: boolean
  onDone(result: { ok: boolean; error?: string }, switched?: ApiKeyView): Promise<void> | void
}

export function ApiKeyList({ provider, keys, disabled, onDone }: ApiKeyListProps): ReactElement {
  const t = useT()
  const text = useModelsText()
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const locked = disabled || busy

  const act = async (work: () => Promise<{ ok: boolean; error?: string }>, switched?: ApiKeyView): Promise<void> => {
    setBusy(true)
    try {
      const r = await work().catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      if (r.ok) {
        setRenaming(null)
        setDeleting(null)
      }
      await onDone(r, r.ok ? switched : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <CredentialList label={text('keyList')} testId={`ms-keys-${provider}`}>
      {keys.map((k) => (
        <CredentialRow key={k.id} active={k.active} testId={`ms-key-${provider}-${k.id}`}>
          {renaming?.id === k.id ? (
            <CredentialRename
              label={text('keyRename')}
              value={renaming.draft}
              disabled={locked}
              saveLabel={t('auth.save')}
              cancelLabel={t('ui.cancel')}
              onChange={(draft) => setRenaming({ id: k.id, draft })}
              onSave={() => void act(() => window.yan.renameApiKey(provider, k.id, renaming.draft))}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <>
              <span className="min-w-0 truncate text-foreground text-sm">{k.label}</span>
              <code className="shrink-0 font-mono text-muted-foreground text-xs">{k.masked}</code>
              <CredentialRowActions
                active={k.active}
                currentLabel={text('keyCurrent')}
                renameLabel={text('keyRename')}
                removeLabel={text('keyDelete')}
                confirmLabel={text('keyDeleteConfirm')}
                confirming={deleting === k.id}
                disabled={locked}
                onRename={() => { setDeleting(null); setRenaming({ id: k.id, draft: k.label }) }}
                onRemove={() => setDeleting(k.id)}
                onConfirm={() => void act(() => window.yan.removeApiKey(provider, k.id))}
                use={
                  <Button variant="outline" size="sm" disabled={locked} data-testid={`ms-key-use-${provider}-${k.id}`} onClick={() => void act(() => window.yan.switchApiKey(provider, k.id), k)}>
                    {text('keyUse')}
                  </Button>
                }
              />
            </>
          )}
        </CredentialRow>
      ))}
    </CredentialList>
  )
}
