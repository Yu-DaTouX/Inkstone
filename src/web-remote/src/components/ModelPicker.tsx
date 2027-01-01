import { useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Brain, CheckIcon, ChevronDown, ChevronRight, SearchIcon, Star, X, ZapIcon } from '@icons'
import { badgeStyle, type CodexBadge } from '@shared/codex-badge'
import { codexNumber, nativeProvider } from '@shared/codex-provider'
import { buildGroupedEntries } from '@shared/model-picker-groups'
import { rankModelPickerSearch } from '@shared/model-picker-search'
import { formatContextWindow, modelKey, type ModelChoice } from '@shared/model-selection'
import type { RemoteModel, RemoteSpeed } from '@shared/remote-protocol'
import { quickModels, shortName } from '../api/model-panel'
import { useOverlayBack } from '../useOverlayBack'
import { Sheet } from './ActionSheet'

interface PickerProps {
  models: readonly (RemoteModel & { accountBadge?: CodexBadge })[]
  favorites: readonly ModelChoice[]
  currentModel: (RemoteModel & { accountBadge?: CodexBadge }) | null
  disabled: boolean
  /** 上一次改动还在路上：面板留着，只是先点不动 */
  changing: boolean
  thinkingLevel: string
  thinkingLevels: readonly string[]
  speed: RemoteSpeed | null
  onSelectModel: (model: RemoteModel) => Promise<void>
  onSelectThinking: (level: string) => Promise<void>
  onSelectSpeed: (speed: RemoteSpeed['value']) => Promise<void>
}

function accountMark(provider?: string | null, badge?: CodexBadge): ReactElement | null {
  const number = codexNumber(provider)
  return number ? <sup className="rw-account-mark" data-custom={badge?.text ? '1' : undefined} style={badgeStyle(badge?.color)}>{badge?.text || number}</sup> : null
}

// 和桌面端 EffortSlider 的 levelFallbackLabel 一致：medium → Medium，xhigh → XHigh
const levelLabel = (level: string): string => level === 'off' ? '不思考' : level === 'xhigh' ? 'XHigh' : level.charAt(0).toUpperCase() + level.slice(1)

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

function ModelSheet({ models, favorites, currentModel, changing, onSelectModel, close }: PickerProps & { close: () => void }): ReactElement {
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
                <button key={m.key} type="button" aria-label={[label, m.showId && m.id, m.instanceDisplayName, multi && (m.accountBadge?.text || codexNumber(m.provider))].filter(Boolean).join(' · ')} title={`${nativeProvider(m.provider)}/${m.id}`} aria-pressed={m.key === active} disabled={changing}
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

function Segment<T extends string>({ label, options, value, disabled, onChange }: { label: string; options: ReadonlyArray<readonly [T, string]>; value: string; disabled: boolean; onChange: (value: T) => void }): ReactElement {
  return (
    <div className="rw-segment" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={key === value} disabled={disabled} onClick={() => { if (key !== value) onChange(key) }}>{text}</button>
      ))}
    </div>
  )
}

/** 选完不关，模型、速度、强度可以接着调；点外面收起 */
function ModelPanel({ at, onMore, close, models, favorites, currentModel, changing, speed, thinkingLevel, thinkingLevels, onSelectModel, onSelectSpeed, onSelectThinking }: PickerProps & { at: Element | null; onMore: () => void; close: () => void }): ReactElement {
  const active = currentModel && modelKey(currentModel)
  // 打开后顺序不再变：选中的那个不会一点就跳到最上面
  const multi = new Set(models.map(m => m.provider).filter(codexNumber)).size > 1
  const [quick] = useState(() => quickModels(models, favorites, currentModel))
  const [choosing, setChoosing] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const previousHeight = useRef(0)
  const level = thinkingLevel || thinkingLevels[0]
  const thinking = choosing && thinkingLevels.length > 1
  function changePage(next: boolean): void {
    previousHeight.current = list.current?.parentElement?.offsetHeight ?? 0
    setChoosing(next)
  }
  useLayoutEffect(() => {
    const body = list.current?.parentElement
    const height = previousHeight.current
    if (!body || !height) return
    previousHeight.current = 0
    const focus = body.querySelector<HTMLButtonElement>(thinking ? 'header button' : '.rw-thinking')
    if (!thinking) focus?.scrollIntoView({ block: 'nearest' })
    if (focus && !focus.disabled) focus.focus()
    else body.closest('dialog')?.focus()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const resize = body.animate([{ height: height + 'px' }, { height: body.offsetHeight + 'px' }], {
      duration: 180, easing: getComputedStyle(body).getPropertyValue('--pop').trim()
    })
    return () => resize.cancel()
  }, [thinking])
  return (
    <Sheet title={thinking ? '思考强度' : '模型'} className="rw-model-panel" at={at} onClose={close} onBack={thinking ? () => changePage(false) : undefined}>
      <div ref={list} key={thinking ? 'levels' : 'models'} className="rw-picker-list" data-testid="remote-model-panel">
        {thinking ? thinkingLevels.map((value) => (
          <button key={value} type="button" className="rw-thinking-option" aria-pressed={value === level} disabled={changing} onClick={() => {
            if (value !== level) void onSelectThinking(value)
            changePage(false)
          }}>
            {levelLabel(value)}
            {value === level ? <CheckIcon size={18} /> : null}
          </button>
        )) : (
          <>
            {quick.map((m) => (
              <button key={modelKey(m)} type="button" aria-pressed={modelKey(m) === active} disabled={changing} onClick={() => { if (modelKey(m) !== active) void onSelectModel(m) }}>
                <span>{m.name || m.id}{multi && accountMark(m.provider, m.accountBadge)}<small>{[providerName(m.provider), m.contextWindow && formatContextWindow(m.contextWindow)].filter(Boolean).join(' · ')}</small></span>
                {modelKey(m) === active ? <CheckIcon size={18} /> : null}
              </button>
            ))}
            {models.length > quick.length ? <button type="button" className="rw-more-models" onClick={onMore}>更多模型<ChevronRight size={16} /></button> : null}
            {speed ? (
              <section>
                <h4>速度</h4>
                <Segment label="速度" value={speed.value} disabled={changing} onChange={(v) => void onSelectSpeed(v)}
                  options={[['standard', '标准'], ['fast', '快速'], ...(speed.ultrafastSupported ? [['ultrafast', '极速'] as const] : [])]} />
              </section>
            ) : null}
            {thinkingLevels.length > 1 ? (
              <button type="button" className="rw-thinking" disabled={changing} onClick={() => changePage(true)}>
                思考强度<span>{levelLabel(level)}<ChevronRight size={16} /></span>
              </button>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  )
}

/** 模型和思考强度合成一个按钮，点开是同一个面板 */
export function ModelPicker(props: PickerProps): ReactElement {
  const [open, setOpen] = useState<'panel' | 'all' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const { currentModel, disabled, speed, thinkingLevel, thinkingLevels } = props
  const name = currentModel?.name || currentModel?.id || '模型'
  const level = thinkingLevels.length > 1 ? levelLabel(thinkingLevel || thinkingLevels[0]) : ''
  const multi = new Set(props.models.map(m => m.provider).filter(codexNumber)).size > 1
  const badge = multi ? props.models.find(m => m.provider === currentModel?.provider)?.accountBadge : undefined
  const account = multi && codexNumber(currentModel?.provider)
  const fast = speed && speed.value !== 'standard'
  return (
    <>
      <button ref={trigger} type="button" className="ui-bare-btn t3-ctl t3-ctl--sm t3-model-trigger t3-model-trigger--owned"
        aria-label={['模型与思考强度', name, account && (badge?.text || account), fast && (speed.value === 'ultrafast' ? '极速' : '快速'), level].filter(Boolean).join('，')}
        aria-haspopup="dialog" aria-expanded={open !== null} disabled={disabled} onClick={() => setOpen('panel')} data-testid="remote-model">
        <span className="t3-model-trigger__row">
          {fast ? <ZapIcon size={14} /> : null}
          <span className="t3-model-trigger__label">{shortName(name)}</span>
          {multi && accountMark(currentModel?.provider, badge)}
          {level ? <span className="rw-level">{level}</span> : null}
          <ChevronDown size={12} />
        </span>
      </button>
      {open === 'panel' ? <ModelPanel {...props} at={trigger.current} onMore={() => setOpen('all')} close={() => setOpen(null)} /> : null}
      {open === 'all' ? <ModelSheet {...props} close={() => setOpen(null)} /> : null}
    </>
  )
}
