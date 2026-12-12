import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { Plus } from '../../ui/icons'
import { Avatar, Button, IconButton, Notice, Skeleton } from '../../ui'
import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList } from '../../ui-coss/autocomplete'
import { Markdown } from '../session/Markdown'
import { Textarea } from '../../ui-coss/textarea'
import { SegmentedChoice } from '../../ui-coss/form-dialogs'
import { Popover, PopoverPopup, useAnchoredPopover } from '../../ui-coss/popover'
import type { PrActionText } from './pr-action-text'

export interface MarkdownEditorProps {
  label: string
  value: string
  onChange: (value: string) => void
  text: PrActionText['edit']
  cwd: string
  placeholder?: string
  rows?: number
  testId?: string
  isDisabled?: boolean
  showLabel?: boolean
}

export function MarkdownEditor({ label, value, onChange, text, cwd, placeholder, rows = 8, testId, isDisabled, showLabel = true }: MarkdownEditorProps): ReactElement {
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  const id = useId()
  return (
    <div className="gh-pr-md" data-testid={testId}>
      <div className="gh-pr-md__bar">
        {showLabel ? (
          <label htmlFor={id} className="font-medium text-sm">
            {label}
          </label>
        ) : (
          <span />
        )}
        <SegmentedChoice<'write' | 'preview'>
          label={text.mode}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'write', label: text.write, testId: testId ? `${testId}-write` : undefined },
            { value: 'preview', label: text.preview, testId: testId ? `${testId}-preview` : undefined }
          ]}
        />
      </div>
      {mode === 'write' ? (
        <Textarea
          id={id}
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          rows={rows}
          placeholder={placeholder}
          disabled={isDisabled}
          style={{ minHeight: `calc(${rows}lh + 0.75rem)`, maxHeight: '50vh' }}
        />
      ) : (
        <div className="gh-pr-md__preview">
          {value.trim() ? <Markdown text={value} sourceCwd={cwd} /> : <Notice variant="hint">{text.previewEmpty}</Notice>}
        </div>
      )}
    </div>
  )
}

export interface CandidatePickerProps {
  cwd: string
  kind: 'reviewers' | 'labels'
  label: string
  exclude: readonly string[]
  onPick: (name: string) => void
  text: PrActionText
  isDisabled?: boolean
  testId?: string
}

interface Candidate {
  id: string
  name: string
  detail: string
}

function CandidateList({ cwd, kind, label, exclude, onPick, text, close }: Omit<CandidatePickerProps, 'isDisabled' | 'testId'> & { close: () => void }): ReactElement {
  const [items, setItems] = useState<Candidate[] | null>(null)
  const [failure, setFailure] = useState('')
  const [query, setQuery] = useState('')

  useEffect(() => {
    let alive = true
    const github = window.yan?.github
    if (!github) {
      setItems([])
      return undefined
    }
    void github
      .candidates(cwd, { kind, perPage: 100 })
      .then((res) => {
        if (!alive) return
        if (!res.ok) {
          setFailure(res.failure?.message ?? '')
          setItems([])
          return
        }
        const next =
          kind === 'labels'
            ? (res.labels ?? []).map((item) => ({ id: item.name ?? '', name: item.name ?? '', detail: item.description ?? '' }))
            : (res.reviewers ?? []).map((item) => ({ id: item.login ?? '', name: item.login ?? '', detail: item.name ?? '' }))
        setItems(next.filter((item) => item.name))
      })
      .catch((cause: unknown) => {
        if (!alive) return
        setFailure(cause instanceof Error ? cause.message : String(cause))
        setItems([])
      })
    return () => {
      alive = false
    }
  }, [cwd, kind])

  const options = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (items ?? []).filter((item) => !exclude.includes(item.name) && (!needle || item.name.toLowerCase().includes(needle) || item.detail.toLowerCase().includes(needle)))
  }, [items, exclude, query])

  return (
    <div className="gh-pr-cand">
      {/* 搜索框和候选列表是一组：打字就地筛选，上下键在列表里移动，回车选中 */}
      <Autocomplete
        inline
        open
        mode="none"
        value={query}
        onValueChange={(next, details) => {
          if (details.reason !== 'item-press') setQuery(next)
        }}
      >
        <AutocompleteInput
          aria-label={`${label} · ${text.edit.search}`}
          placeholder={text.edit.search}
          autoFocus
          onKeyDown={(event) => {
            // 有内容时 Esc 先清空搜索，没内容时照常关掉弹层
            if (event.key === 'Escape' && query !== '') {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
            }
          }}
        />
        {items === null ? (
          <div className="gh-pr-cand__loading" aria-busy="true">
            <Skeleton width="70%" />
            <Skeleton width="55%" />
            <Skeleton width="62%" />
          </div>
        ) : options.length === 0 ? (
          <span className="gh-pr-cand__empty ui-meta-text">{failure ? `${text.edit.candidatesFailed}：${failure}` : items.length ? text.summary.searchEmpty : text.edit.noCandidates}</span>
        ) : (
          <AutocompleteList aria-label={label} className="ui-listbox gh-pr-cand__list">
            {options.map((item) => (
              <AutocompleteItem
                key={item.id}
                value={item.name}
                className="ui-listbox__item"
                onClick={() => {
                  onPick(item.name)
                  close()
                }}
              >
                <span className="gh-pr-cand__item">
                  {kind === 'reviewers' ? <Avatar name={item.name} /> : null}
                  <span>{item.name}</span>
                  {item.detail ? <span className="gh-pr-cand__detail ui-meta-text">{item.detail}</span> : null}
                </span>
              </AutocompleteItem>
            ))}
          </AutocompleteList>
        )}
      </Autocomplete>
    </div>
  )
}

export function CandidatePicker({ isDisabled, testId, ...props }: CandidatePickerProps): ReactElement {
  const picker = useAnchoredPopover()
  return (
    <>
      <IconButton
        ref={picker.anchorRef}
        size="xs"
        variant="ghost"
        aria-label={props.label}
        aria-expanded={picker.open}
        aria-haspopup="dialog"
        isDisabled={isDisabled}
        data-testid={testId}
        onPress={picker.toggle}
      >
        <Plus size={12} aria-hidden />
      </IconButton>
      <Popover open={picker.open} onOpenChange={picker.onOpenChange}>
        <PopoverPopup anchor={picker.anchorRef} align="end" className="gh-pr-cand-pop" aria-label={props.label}>
          <CandidateList {...props} close={() => picker.setOpen(false)} />
        </PopoverPopup>
      </Popover>
    </>
  )
}

export interface EditFooterProps {
  text: PrActionText['edit']
  busy: boolean
  canSave: boolean
  onSave: () => void
  onCancel: () => void
  testId?: string
}

export function EditFooter({ text, busy, canSave, onSave, onCancel, testId }: EditFooterProps): ReactElement {
  return (
    <div className="gh-pr-act__footer">
      <Button size="sm" variant="ghost" onPress={onCancel} isDisabled={busy}>
        {text.cancel}
      </Button>
      <Button size="sm" variant="primary" onPress={onSave} isDisabled={!canSave} isPending={busy} data-testid={testId}>
        {text.save}
      </Button>
    </div>
  )
}
