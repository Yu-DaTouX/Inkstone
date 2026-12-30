import { useState, type ReactElement } from 'react'
import type { OAuthAccountView } from '../../../../../shared/oauth-accounts'
import type { CodexBadge, CodexBadges } from '../../../../../shared/codex-badge'
import { AccountBadgeEditor } from './AccountBadgeEditor'
import { useT } from '../../../i18n'
import { Badge, Button } from '../coss/kit'
import { CredentialList, CredentialRename, CredentialRow, CredentialRowActions } from './credential-list'
import { useModelsText } from './models-text'
import { PrivateText } from '../../../ui-coss/private-mask'

interface Account extends OAuthAccountView {
  plan?: string
  instance?: string
}

interface SubscriptionAccountListProps {
  provider: string
  name: string
  accounts: Account[]
  badges?: CodexBadges
  onBadge(instance: string, badge: CodexBadge): Promise<void>
  disabled: boolean
  onSwitch(account: Account): void
  onRemove(account: Account): void
  onRename?(account: Account, label: string): void
}

function accountAlias(account: Account): string {
  return account.label && !account.label.includes('@') ? account.label : ''
}

export function SubscriptionAccountList({ provider, name, accounts, badges, onBadge, disabled, onSwitch, onRemove, onRename }: SubscriptionAccountListProps): ReactElement {
  const t = useT()
  const text = useModelsText()
  const [deleting, setDeleting] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ key: string; draft: string } | null>(null)

  return (
    <CredentialList label={text('accountList').replace('{provider}', name)} testId={`ms-${provider}-accounts`}>
      {accounts.map((account, index) => (
        <CredentialRow key={account.key} active={account.active}>
          {renaming?.key === account.key ? (
            <CredentialRename
              label={text('keyRename')}
              value={renaming.draft}
              disabled={disabled}
              saveLabel={t('auth.save')}
              cancelLabel={t('ui.cancel')}
              onChange={(draft) => setRenaming({ key: account.key, draft })}
              onSave={() => {
                onRename?.(account, renaming.draft)
                setRenaming(null)
              }}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <>
              {provider === 'codex' && accounts.length > 1 && account.instance ? (
                <AccountBadgeEditor instance={account.instance} badge={badges?.[account.instance]} disabled={disabled}
                  onSave={badge => onBadge(account.instance!, badge)} />
              ) : null}
              <span className="min-w-0 truncate text-foreground text-sm">
                {accountAlias(account) || (account.email
                  ? <PrivateText value={account.email} showLabel={t('quota.showEmail')} hideLabel={t('quota.hideEmail')} />
                  : `${name} · ${index + 1}`)}
              </span>
              {account.plan ? <Badge variant="info" size="sm">{account.plan.toUpperCase()}</Badge> : null}
              <CredentialRowActions
                active={account.active}
                currentLabel={text('keyCurrent')}
                renameLabel={onRename ? text('keyRename') : undefined}
                removeLabel={text('keyDelete')}
                confirmLabel={text('keyDeleteConfirm')}
                confirming={deleting === account.key}
                disabled={disabled}
                removeTestId={`ms-${provider}-remove`}
                confirmTestId={`ms-${provider}-remove-confirm`}
                onRename={() => { setDeleting(null); setRenaming({ key: account.key, draft: accountAlias(account) }) }}
                onRemove={() => setDeleting(account.key)}
                onConfirm={() => { setDeleting(null); onRemove(account) }}
                use={
                  <Button variant="outline" size="sm" disabled={disabled} data-testid={`ms-${provider}-use`} onClick={() => { setDeleting(null); onSwitch(account) }}>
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
