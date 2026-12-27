import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { subscriptionAccountName, type Subscription } from '../../../../../shared/subscription-schedule'
import { useI18n, useT } from '../../../i18n'
import { Checkbox } from '../../../ui-coss/checkbox'
import { Popover, PopoverPopup, PopoverTrigger } from '../../../ui-coss/popover'
import { PrivateText } from '../../../ui-coss/private-mask'
import { selectTriggerIconClassName, selectTriggerVariants } from '../../../ui-coss/select'
import { cn } from '../../../ui-coss/cn'
import { ChevronsUpDown } from '../../../ui/icons'
import { Badge } from '../coss/kit'

interface Account { key: string; email?: string; label?: string; plan?: string; active: boolean }
type Pools = Record<Subscription, Account[] | undefined>

/** 读不到的一家是 undefined（例如凭据库锁着），界面据此不把已选账号误报成「已移除」 */
export function useSubscriptionAccounts(): { accounts: Pools; reload: () => void } {
  const [accounts, setAccounts] = useState<Pools>({ 'openai-codex': undefined, anthropic: undefined })
  const reload = useCallback((): void => {
    void Promise.allSettled([window.yan.codexAccounts(), window.yan.oauthAccounts()]).then(([codex, others]) => setAccounts({
      'openai-codex': codex.status === 'fulfilled' ? codex.value : undefined,
      anthropic: others.status === 'fulfilled' ? others.value.anthropic ?? [] : undefined
    }))
  }, [])
  useEffect(reload, [reload])
  return { accounts, reload }
}

export function SubscriptionAccounts({ provider, name, accounts, selected, onOpen, onChange }: {
  provider: Subscription
  name: string
  accounts: Account[] | undefined
  selected: string[]
  onOpen: () => void
  onChange: (change: (keys: string[]) => string[]) => void
}): ReactElement | null {
  const t = useT()
  const en = useI18n().lang === 'en-US'
  const known = accounts ?? []
  if (known.length < 2 && selected.length === 0) return null
  const missing = accounts ? selected.filter((key) => !accounts.some((account) => account.key === key)) : []
  const follow = en ? 'Current account' : '当前账号'
  const only = selected.length === 1 ? known.findIndex((account) => account.key === selected[0]) : -1
  const summary = !selected.length ? follow
    : only >= 0 ? subscriptionAccountName(known[only], only, en)
      : en ? `${selected.length} account${selected.length > 1 ? 's' : ''}` : `${selected.length} 个账号`
  const toggle = (key: string, on: boolean): void => onChange((keys) => on ? [...new Set([...keys, key])] : keys.filter((item) => item !== key))
  const row = 'flex min-h-(--size-menu-row) items-center gap-2 rounded-(--r-ctl) px-2 py-1 text-sm hover:bg-accent'
  return (
    <Popover onOpenChange={(open) => { if (open) onOpen() }}>
      <PopoverTrigger className={cn(selectTriggerVariants({ size: 'sm' }), 'w-36')} aria-label={`${name} ${en ? 'accounts' : '账号'}: ${summary}`} data-testid={`subscription-accounts-${provider}`}>
        <span className="flex-1 truncate">{summary}</span>
        <span><ChevronsUpDown className={selectTriggerIconClassName} /></span>
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact" className="min-w-56" aria-label={`${name} ${en ? 'accounts' : '账号'}`} testId={`subscription-accounts-${provider}-list`}>
        <label className={row} data-account="current">
          <Checkbox checked={!selected.length} disabled={!selected.length} className="data-disabled:opacity-100" onCheckedChange={() => onChange(() => [])} />
          {follow}
        </label>
        <div className="mx-2 my-1 h-px bg-border" role="separator" />
        {known.map((account, index) => {
          const title = subscriptionAccountName(account, index, en)
          return (
            <div key={account.key} className={row} data-account={account.key}>
              <label className="flex flex-1 items-center gap-2 whitespace-nowrap">
                <Checkbox checked={selected.includes(account.key)} onCheckedChange={(on) => toggle(account.key, on)} />
                {title}
              </label>
              {account.active ? <Badge variant="outline" size="sm">{en ? 'Current' : '当前'}</Badge> : null}
              {account.plan ? <Badge variant="info" size="sm">{account.plan.toUpperCase()}</Badge> : null}
              {account.email ? <PrivateText className="text-muted-foreground text-xs" value={account.email} showLabel={t('quota.showEmail')} hideLabel={t('quota.hideEmail')} /> : null}
            </div>
          )
        })}
        {missing.map((key) => (
          <label key={key} className={row} data-account={key}>
            <Checkbox checked onCheckedChange={() => toggle(key, false)} />
            <span className="text-muted-foreground">{en ? 'Removed account' : '已移除的账号'}</span>
          </label>
        ))}
      </PopoverPopup>
    </Popover>
  )
}
