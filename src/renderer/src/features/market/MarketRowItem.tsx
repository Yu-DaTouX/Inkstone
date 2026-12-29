import type { CSSProperties, ReactElement } from 'react'
import type { MarketItem } from '../../../../shared/market'
import { Check, CheckCircle2, Download, Plus, Sparkles, Users } from '../../ui/icons'
import { isTerminalOnly } from '../../../../shared/market'
import { compatBadgeTone, marketText } from './market-text'
import { launchAiInstall } from './ai-install'
import { MarketItemIcon } from './MarketItemIcon'
import { useMarketTranslation } from './market-translate'

export function MarketRowItem({
  item,
  index,
  lang,
  cwd,
  autoTranslate,
  onSelect
}: {
  item: MarketItem
  index: number
  lang: string
  cwd: string
  autoTranslate: boolean
  onSelect: () => void
}): ReactElement {
  const txt = marketText(lang)
  const isTuiOnly = isTerminalOnly(item)
  const isVerified = item.trust === 'official' || item.trust === 'curated'
  const multiAccount = item.actionTarget.type === 'mcp' && item.actionTarget.spec.supportsMultiAccount === true
  const instanceCount = item.matchedInstances?.length ?? 0
  const tr = useMarketTranslation(item.desc, autoTranslate && (item.kind === 'skill' || item.kind === 'mcp' || item.kind === 'pi-package'))

  const metaParts: string[] = [txt.kindLabel(item.kind)]
  if (item.publisher) {
    metaParts.push(txt.providedBy(item.publisher))
  } else {
    metaParts.push(txt.originLabel(item.origin))
  }
  if (multiAccount) {
    metaParts.push(
      instanceCount > 0
        ? (lang === 'en-US' ? `${instanceCount} accounts` : `${instanceCount} 个账号`)
        : (lang === 'en-US' ? 'Multi-account' : '支持多账号')
    )
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className="market-row"
      style={{ '--market-stagger': `${Math.min(index, 12) * 18}ms` } as CSSProperties}
      data-muted={isTuiOnly ? '1' : '0'}
      data-testid={`market-card-${item.id}`}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
    >
      <MarketItemIcon item={item} />

      <div className="market-row-body">
        <div className="market-row-head">
          <span className="market-row-title">{item.name}</span>
          {isVerified ? (
            <CheckCircle2 className="market-verified-ico size-3.5" aria-label={txt.trustLabel(item.trust)} />
          ) : null}
          {item.compat ? (
            <span className="market-badge" data-tone={compatBadgeTone(item.compat.level)}>
              {txt.compatLabel(item.compat.level)}
            </span>
          ) : null}
        </div>

        {tr.status === 'streaming' || tr.status === 'done' ? (
          <div className="market-bilingual" data-testid="market-card-bilingual">
            <p className="market-row-desc market-tr-text">
              {tr.displayText}
              {tr.status === 'streaming' ? <span className="market-tr-caret" aria-hidden="true" /> : null}
            </p>
            <p className="market-tr-orig" title={item.desc}>{item.desc}</p>
          </div>
        ) : (
          <p className="market-row-desc">{item.desc}</p>
        )}

        <div className="market-row-meta">
          <span>{metaParts.join(' · ')}</span>
          {multiAccount ? <Users className="size-3" aria-hidden="true" /> : null}
          {item.downloads !== undefined ? (
            <span className="market-row-downloads" title={txt.downloadsHint(item.downloads.toLocaleString(lang))} data-testid="market-row-downloads">
              <Download className="size-3" aria-hidden="true" />
              {item.downloads.toLocaleString(lang, { notation: 'compact', maximumFractionDigits: 1 })}
            </span>
          ) : null}
        </div>
      </div>

      <div className="market-row-action">
        {item.installed ? (
          <span className="market-row-installed" data-tone={item.updateAvailable ? 'warn' : 'ok'}>
            {item.updateAvailable ? txt.updateAvailable : <Check className="size-3.5" />}
          </span>
        ) : (
          <button
            type="button"
            className="market-row-add"
            title={txt.aiInstallHint}
            aria-label={`${txt.aiInstall} ${item.name}`}
            data-testid={`market-card-ai-install-${item.id}`}
            onClick={(event) => {
              event.stopPropagation()
              void launchAiInstall({ item, lang, scope: 'global', cwd })
            }}
          >
            <Plus className="size-4 market-row-add-plus" />
            <span className="market-row-add-label">
              <Sparkles className="size-3" />
              {txt.aiInstall}
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
