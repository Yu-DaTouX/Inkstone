import { useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Brain, CheckIcon, ChevronDown, SearchIcon, Star, X } from '@icons'
import { badgeStyle, type CodexBadge } from '@shared/codex-badge'
import { codexNumber, nativeProvider } from '@shared/codex-provider'
import { buildGroupedEntries } from '@shared/model-picker-groups'
import { rankModelPickerSearch } from '@shared/model-picker-search'
import { formatContextWindow, modelKey, type ModelChoice } from '@shared/model-selection'
import type { RemoteModel } from '@shared/remote-protocol'
import { useOverlayBack } from '../useOverlayBack'

interface PickerProps {
  models: readonly (RemoteModel & { accountBadge?: CodexBadge })[]
  favorites: readonly ModelChoice[]
  currentModel: RemoteModel | null
  disabled: boolean
  onSelectModel: (model: RemoteModel) => Promise<void>
}

function accountMark(provider?: string | null, badge?: CodexBadge): ReactElement | null {
  const number = codexNumber(provider)
  return number ? <sup className="rw-account-mark" data-custom={badge?.text ? '1' : undefined} style={badgeStyle(badge?.color)}>{badge?.text || number}</sup> : null
}

function providerName(id: string): string {
  switch (nativeProvider(id)) {
    case 'openai-codex': return 'Codex'
    case 'openai': return 'OpenAI'
    case 'azure-openai-responses': return 'Azure OpenAI'
    case 'anthropic': return 'Anthropic'
    case 'google': return 'Google'
    case 'google-gemini-cli': return 'Gemini CLI'
    case 'google-antigravity': return 'Antigravity'
    case 'google-vertex': return 'Vertex AI'
    case 'openrouter': return 'OpenRouter'
    case 'deepseek': return 'DeepSeek'
    case 'opencode-go': return 'OpenCode Go'
    case 'opencode-zen': return 'OpenCode Zen'
    case 'commandcode': return 'Command Code'
    case 'github-copilot': return 'GitHub Copilot'
    case 'xai': return 'xAI'
    case 'mistral': return 'Mistral'
    case 'groq': return 'Groq'
    case 'ollama': return 'Ollama'
    case 'lmstudio': return 'LM Studio'
    case 'minimax': return 'MiniMax'
    case 'moonshot': return 'Moonshot'
    case 'zhipu': return '智谱'
    case 'qwen': return 'Qwen'
    case 'volcengine': return '火山引擎'
    default: return id
  }
}

function ModelSheet({ models, favorites, currentModel, disabled, onSelectModel, close }: PickerProps & { close: () => void }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(false)
  const active = currentModel && modelKey(currentModel)
  const keys = useMemo(() => new Set(favorites.map(modelKey)), [favorites])
  const providers = useMemo(() => [...new Set(models.map(m => m.provider))], [models])
  const multi = providers.filter(codexNumber).length > 1
  const items = useMemo(() => {
    const names = new Map<string, number>()
    for (const model of models) {
      const key = modelKey({ provider: model.provider, id: model.name || model.id })
      names.set(key, (names.get(key) ?? 0) + 1)
    }
    return models.map(m => ({
      ...m, key: modelKey(m), slug: m.id, instanceDisplayName: providerName(m.provider),
      showId: (names.get(modelKey({ provider: m.provider, id: m.name || m.id })) ?? 0) > 1
    }))
  }, [models])
  const hasFavorites = items.some(item => keys.has(item.key))
  // null 为全部，空串为收藏。服务商 ID 非空，不能拿一个可能的 ID 当保留字。
  const [scope, setScope] = useState<string | null>(() => active && keys.has(active) ? '' : currentModel?.provider ?? null)
  const selected = scope === null || (scope === '' ? hasFavorites : providers.includes(scope)) ? scope : null
  const searching = query.trim() !== ''
  const entries = useMemo(() => {
    const pool = items.filter(item => selected === null || (selected === '' ? keys.has(item.key) : selected === item.provider))
    if (searching) return rankModelPickerSearch(pool, query, item => ({
      name: item.name || item.id, shortName: item.id, driverKind: item.provider,
      providerDisplayName: item.instanceDisplayName, isFavorite: keys.has(item.key)
    })).map(model => ({ kind: 'model' as const, model }))
    if (!selected) return pool.map(model => ({ kind: 'model' as const, model }))
    return buildGroupedEntries({
      models: pool, isFavorite: item => keys.has(item.key), isActive: item => item.key === active,
      legacyExpanded: expanded, favoritesLabel: '收藏', othersLabel: '其他'
    })
  }, [items, selected, keys, active, expanded, searching, query])

  useOverlayBack([{ open: true, close }])
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    if (matchMedia('(pointer: fine)').matches) el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector('nav [aria-pressed=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    list.current!.scrollTop = 0
    if (!query) list.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, query])

  const filter = (id: string | null, label: string): ReactElement => {
    const number = multi && codexNumber(id)
    const badge = number ? models.find(m => m.provider === id)?.accountBadge : undefined
    return (
      <button type="button" key={JSON.stringify(id)} aria-pressed={selected === id} onClick={() => { setScope(id); setExpanded(false) }}>
        {id === '' && <Star size={15} />}
        {number
          ? <span className="rw-codex-icon" aria-label={`${label} ${badge?.text || number}`} role="img">{accountMark(id, badge)}</span>
          : label}
      </button>
    )
  }
  return (
    <dialog ref={dialog} className="rw-picker rw-model-sheet" aria-label="选择模型" onCancel={close}
      onClick={e => { if (e.target === e.currentTarget) close() }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
        const input = e.target instanceof HTMLInputElement
        if (!input && !list.current?.contains(e.target as Node)) return
        const rows = Array.from(list.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        if (e.key === 'Enter') {
          if (input && searching) { e.preventDefault(); rows[0]?.click() }
          return
        }
        e.preventDefault()
        const index = rows.indexOf(document.activeElement as HTMLButtonElement)
        const next = index < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : index + (e.key === 'ArrowDown' ? 1 : -1)
        if (next < 0) dialog.current?.querySelector('input')?.focus()
        else rows[next]?.focus()
      }}>
      <div className="rw-picker-body">
        <header><strong>选择模型</strong><button type="button" aria-label="关闭" onClick={close}><X size={18} /></button></header>
        <label className="rw-picker-search">
          <SearchIcon size={17} />
          <input type="search" aria-label="搜索供应商或模型" placeholder="搜索供应商或模型" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="rw-model-content">
          <nav aria-label="模型范围">
            {hasFavorites && filter('', '收藏')}
            {filter(null, '全部')}
            {providers.map(provider => filter(provider, providerName(provider)))}
          </nav>
          <div ref={list} className="rw-picker-list">
            {entries.map(entry => {
              if (entry.kind === 'header') return <h3 key={`section:${entry.key}`}>{entry.label}</h3>
              if (entry.kind === 'legacy') return (
                <button key="legacy" type="button" className="rw-legacy" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
                  旧版模型 · {entry.count}<ChevronDown size={15} />
                </button>
              )
              const m = entry.model
              const label = m.name || m.id
              const detail = [!selected && m.instanceDisplayName, m.showId && m.id, m.contextWindow && `${formatContextWindow(m.contextWindow)} 上下文`].filter(Boolean).join(' · ')
              return (
                <button key={m.key} type="button" aria-label={[label, m.showId && m.id, m.instanceDisplayName, multi && (m.accountBadge?.text || codexNumber(m.provider))].filter(Boolean).join(' · ')} title={`${nativeProvider(m.provider)}/${m.id}`} aria-pressed={m.key === active} disabled={disabled}
                  onClick={() => { close(); if (m.key !== active) void onSelectModel(m) }}>
                  <span className="rw-model-text">{label}{multi && accountMark(m.provider, m.accountBadge)}{detail && <small>{detail}</small>}</span>
                  {m.reasoning && <Brain size={15} aria-label="支持推理" />}
                  {keys.has(m.key) && <Star size={15} aria-label="已收藏" />}
                  <span className="rw-model-check">{m.key === active && <CheckIcon size={18} />}</span>
                </button>
              )
            })}
            {!entries.length && <p role="status">没有匹配的模型{selected !== null ? '，可切换到「全部」搜索' : '，请换个关键词'}</p>}
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function ModelPicker(props: PickerProps): ReactElement {
  const [open, setOpen] = useState(false)
  const { currentModel, disabled } = props
  const label = currentModel?.name || currentModel?.id || '模型'
  const multi = new Set(props.models.map(m => m.provider).filter(codexNumber)).size > 1
  const badge = multi ? props.models.find(m => m.provider === currentModel?.provider)?.accountBadge : undefined
  return (
    <>
      <button type="button" className="ui-bare-btn t3-ctl t3-ctl--sm t3-model-trigger t3-model-trigger--owned" aria-label="选择模型"
        aria-description={currentModel ? [nativeProvider(currentModel.provider), multi && (badge?.text || codexNumber(currentModel.provider)), label].filter(Boolean).join(' ') : undefined}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
        <span className="t3-model-trigger__row"><span className="t3-model-trigger__label">{label}</span>{multi && accountMark(currentModel?.provider, badge)}<ChevronDown size={13} /></span>
      </button>
      {open && <ModelSheet {...props} close={() => setOpen(false)} />}
    </>
  )
}
