import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement, type ReactNode, type RefObject } from 'react'
import { ArrowLeft, Check, GitBranch, Plus } from '../../ui/icons'
import { Button, ListBoxItem, MiddleTruncate, Notice, Select, Spinner, TextField } from '../../ui'
import { cx } from '../../ui/cx'
import { CONTROL_ICON_SIZE } from '../../ui/sizes'
import { Autocomplete, AutocompleteGroup, AutocompleteGroupLabel, AutocompleteInput, AutocompleteItem, AutocompleteList } from '../../ui-coss/autocomplete'
import { Popover, PopoverPopup, keepOpenForAnchor } from '../../ui-coss/popover'
import { useI18n, type MessageKey } from '../../i18n'
import { useStore } from '../../state/store'
import type { GitRefOption, GitRepoState } from '../../../../shared/git'
import type { GitActionExpected } from '../../../../shared/git-actions'
import { GitFailureNotice } from './GitFailureNotice'
import { branchNameIssue, buildBranchList, cwdBusy, type BranchBlock, type BranchNameIssue, type BranchOption } from './git-flow'
import { useGitAction } from './use-git-action'
import './git-flow.css'

export interface BranchPickerProps {
  cwd: string
  triggerRef: RefObject<Element | null>
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  onChanged?: () => void
  onShowFile?: (path: string) => void
}

interface PickerSnapshot {
  repo: GitRepoState | null
  expected: GitActionExpected | undefined
  refs: GitRefOption[]
  busyBranches: string[]
  error: string
}

const CREATE_KEY = '__create__'
const CURRENT_START = '__current__'

const BLOCK_REASON: Record<BranchBlock, MessageKey> = {
  current: 'gitflow.branch.current',
  worktree: 'gitflow.branch.busyWorktree',
  running: 'gitflow.branch.busyRunning'
}

const NAME_ISSUE: Record<BranchNameIssue, MessageKey> = {
  empty: 'gitflow.name.empty',
  'too-long': 'gitflow.name.tooLong',
  'leading-dash': 'gitflow.name.leadingDash',
  'slash-edge': 'gitflow.name.slashEdge',
  'dot-end': 'gitflow.name.dotEnd',
  'double-dot': 'gitflow.name.doubleDot',
  'double-slash': 'gitflow.name.doubleSlash',
  'at-brace': 'gitflow.name.atBrace',
  'bad-char': 'gitflow.name.badChar',
  control: 'gitflow.name.control',
  exists: 'gitflow.name.exists'
}

// 加载态只有一行、列表态约 420px：若交给碰撞检测，加载完会从下方翻到上方，所以打开时按列表高度定好一侧
const PICKER_FULL_HEIGHT = 440

function pickSide(trigger: Element | null): 'top' | 'bottom' {
  if (!trigger) return 'bottom'
  const rect = trigger.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom
  return below < PICKER_FULL_HEIGHT && rect.top > below ? 'top' : 'bottom'
}

export function BranchPicker({ cwd, triggerRef, isOpen, onOpenChange, onChanged, onShowFile }: BranchPickerProps): ReactElement {
  const { t } = useI18n()
  const sideRef = useRef<'top' | 'bottom'>('bottom')
  const side = useMemo(() => {
    if (isOpen) sideRef.current = pickSide(triggerRef.current)
    return sideRef.current
  }, [isOpen, triggerRef])
  return (
    <Popover
      open={isOpen}
      onOpenChange={(next, details) => {
        if (keepOpenForAnchor(triggerRef, next, details)) return
        onOpenChange(next)
      }}
    >
      <PopoverPopup
        anchor={triggerRef}
        side={side}
        align="start"
        className="gitflow-branch"
        aria-label={t('gitflow.branch.dialog')}
        testId="git-branch-picker"
      >
        <div className="gitflow-branch__dialog">
          {isOpen ? <BranchPickerBody cwd={cwd} onClose={() => onOpenChange(false)} onChanged={onChanged} onShowFile={onShowFile} /> : null}
        </div>
      </PopoverPopup>
    </Popover>
  )
}

function BranchPickerBody({ cwd, onClose, onChanged, onShowFile }: { cwd: string; onClose: () => void; onChanged?: () => void; onShowFile?: (path: string) => void }): ReactElement {
  const { t } = useI18n()
  const [snapshot, setSnapshot] = useState<PickerSnapshot | null>(null)
  const [tick, setTick] = useState(0)
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'list' | 'create'>('list')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [start, setStart] = useState(CURRENT_START)

  useEffect(() => {
    const git = window.yan?.git
    if (!git) {
      setSnapshot({ repo: null, expected: undefined, refs: [], busyBranches: [], error: t('gitflow.branch.unavailable') })
      return undefined
    }
    let alive = true
    void Promise.all([git.state(cwd), git.refs(cwd)])
      .then(([state, refs]) => {
        if (!alive) return
        setSnapshot({
          repo: state.repo,
          expected: state.expected,
          refs: refs.refs ?? [],
          busyBranches: refs.busyBranches ?? [],
          error: refs.ok ? state.error ?? '' : refs.error ?? state.error ?? ''
        })
      })
      .catch((error: unknown) => {
        if (alive) setSnapshot({ repo: null, expected: undefined, refs: [], busyBranches: [], error: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      alive = false
    }
  }, [cwd, tick, t])

  const reload = useCallback(() => setTick((n) => n + 1), [])
  const runner = useGitAction(cwd, snapshot?.expected, reload)
  const repo = snapshot?.repo ?? null
  const running = useStore((s) => cwdBusy(s.runners, repo?.root ?? cwd))
  const list = useMemo(
    () => buildBranchList({ refs: snapshot?.refs ?? [], busyBranches: snapshot?.busyBranches ?? [], currentBranch: repo?.branch ?? null, query, running }),
    [snapshot, repo?.branch, query, running]
  )
  const localNames = useMemo(() => (snapshot?.refs ?? []).filter((ref) => ref.kind === 'local' || ref.kind === 'head').map((ref) => ref.ref), [snapshot])
  const startOptions = useMemo(() => {
    const refs = snapshot?.refs ?? []
    const seen = new Set<string>()
    const out: { id: string; label: string }[] = [
      { id: CURRENT_START, label: t('gitflow.branch.startCurrent', { branch: repo?.branch ?? 'HEAD' }) }
    ]
    for (const ref of refs) {
      if (ref.kind === 'tag' || ref.current || ref.ref === repo?.branch || ref.label.endsWith('/HEAD') || seen.has(ref.ref)) continue
      seen.add(ref.ref)
      out.push({ id: ref.ref, label: ref.ref })
    }
    return out
  }, [snapshot, repo?.branch, t])

  const finish = (): void => {
    onChanged?.()
    onClose()
  }

  const pick = async (option: BranchOption): Promise<void> => {
    if (option.block) return
    if (option.pick.kind === 'switch') {
      const res = await runner.run({ kind: 'switch-branch', branch: option.pick.branch })
      if (res?.ok) finish()
      return
    }
    const res = await runner.run({ kind: 'create-branch', branch: option.pick.branch, startPoint: option.pick.startPoint, checkout: true })
    if (res?.ok) finish()
  }

  const openCreate = (): void => {
    setName(query.trim())
    setNameTouched(query.trim().length > 0)
    setStart(CURRENT_START)
    runner.clear()
    setMode('create')
  }

  const issue = branchNameIssue(name, localNames)
  const createBlocked = running || !!issue || !snapshot?.expected
  const submitCreate = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    setNameTouched(true)
    if (createBlocked) return
    const branch = name.trim()
    const res = await runner.run({ kind: 'create-branch', branch, startPoint: start === CURRENT_START ? null : start, checkout: true })
    if (res?.ok) finish()
  }

  const failedFiles = runner.failure?.view.code === 'dirty-blocks-switch' ? runner.failure.view.files : []
  const failure = runner.failure ? (
    <GitFailureNotice
      className="gitflow-branch__failure"
      view={runner.failure.view}
      busy={!!runner.busy}
      onShowFiles={
        onShowFile && failedFiles.length > 0
          ? () => {
              onShowFile(failedFiles[0])
              onClose()
            }
          : undefined
      }
      onRetry={() => {
        const input = runner.failure?.input
        if (input) void runner.run(input)
      }}
      onRefresh={() => {
        runner.clear()
        reload()
      }}
      onDismiss={runner.clear}
    />
  ) : null

  if (!snapshot) {
    return (
      <Notice variant="hint" icon={<Spinner size="xs" />} className="gitflow-branch__note">
        {t('gitflow.branch.loading')}
      </Notice>
    )
  }

  if (mode === 'create') {
    return (
      <form className="gitflow-branch__create" onSubmit={(event) => void submitCreate(event)} data-testid="git-branch-create">
        <div className="gitflow-branch__create-head">
          <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onPress={() => setMode('list')}>
            {t('gitflow.branch.back')}
          </Button>
        </div>
        <TextField
          label={t('gitflow.branch.name')}
          value={name}
          autoFocus
          onChange={(value) => {
            setName(value)
            setNameTouched(true)
          }}
          isInvalid={nameTouched && !!issue}
          errorMessage={issue ? t(NAME_ISSUE[issue]) : undefined}
          placeholder={t('gitflow.branch.namePlaceholder')}
          data-testid="git-branch-name"
        />
        <Select
          label={t('gitflow.branch.startPoint')}
          selectedKey={start}
          onSelectionChange={(key) => setStart(String(key ?? CURRENT_START))}
          data-testid="git-branch-start"
        >
          {startOptions.map((option) => (
            <ListBoxItem key={option.id} id={option.id} textValue={option.label}>
              {option.label}
            </ListBoxItem>
          ))}
        </Select>
        {running ? (
          <Notice variant="hint" tone="ask" className="gitflow-branch__note">
            {t('gitflow.branch.busyRunning')}
          </Notice>
        ) : null}
        {failure}
        <div className="gitflow-branch__create-foot">
          <Button type="submit" size="sm" variant="primary" isDisabled={createBlocked} isPending={runner.busy === 'create-branch'} data-testid="git-branch-create-submit">
            {t('gitflow.branch.createSubmit')}
          </Button>
        </div>
      </form>
    )
  }

  const reasonOf = (option: BranchOption): string | undefined => (option.block ? t(BLOCK_REASON[option.block]) : undefined)
  const trimmed = query.trim()
  const empty = list.local.length === 0 && list.remote.length === 0

  return (
    <div className="gitflow-branch__list">
      {repo?.detached ? (
        <Notice variant="hint" className="gitflow-branch__note" data-testid="git-branch-detached">
          {t('gitflow.branch.detachedHint', { sha: repo.head?.slice(0, 7) ?? 'HEAD' })}
        </Notice>
      ) : null}
      {/* 搜索框和列表是一组：打字就地筛选，上下键在列表里移动，回车选中 */}
      <Autocomplete
        inline
        open
        mode="none"
        value={query}
        onValueChange={(next, details) => {
          // 选中某项时不把它的名字填进搜索框
          if (details.reason !== 'item-press') setQuery(next)
        }}
      >
        <AutocompleteInput
          aria-label={t('gitflow.branch.search')}
          placeholder={t('gitflow.branch.search')}
          autoFocus
          className="gitflow-branch__search"
          data-testid="git-branch-search"
          onKeyDown={(event) => {
            // 有内容时 Esc 先清空搜索，没内容时照常关掉弹层
            if (event.key === 'Escape' && query !== '') {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
            }
          }}
        />
        {empty && trimmed ? (
          <Notice variant="hint" className="gitflow-branch__note" data-testid="git-branch-empty">
            {t('gitflow.branch.empty')}
          </Notice>
        ) : null}
        <AutocompleteList aria-label={t('gitflow.branch.dialog')} className="ui-menu gitflow-branch__menu">
          {list.local.length > 0 ? (
            <AutocompleteGroup className="ui-menu__section">
              <AutocompleteGroupLabel>{t('gitflow.branch.local')}</AutocompleteGroupLabel>
              {list.local.map((option) => (
                <BranchItem
                  key={option.id}
                  value={option.name}
                  icon={<GitBranch size={14} />}
                  current={option.current}
                  disabled={!!option.block || !!runner.busy}
                  reason={reasonOf(option)}
                  onPick={() => void pick(option)}
                >
                  <MiddleTruncate value={option.name} />
                </BranchItem>
              ))}
            </AutocompleteGroup>
          ) : null}
          {list.remote.length > 0 ? (
            <AutocompleteGroup className="ui-menu__section">
              <AutocompleteGroupLabel>{t('gitflow.branch.remote')}</AutocompleteGroupLabel>
              {list.remote.map((option) => (
                <BranchItem
                  key={option.id}
                  value={option.ref}
                  icon={<GitBranch size={14} />}
                  description={t('gitflow.branch.tracks')}
                  disabled={!!option.block || !!runner.busy}
                  reason={reasonOf(option)}
                  onPick={() => void pick(option)}
                >
                  <MiddleTruncate value={option.ref} />
                </BranchItem>
              ))}
            </AutocompleteGroup>
          ) : null}
          <AutocompleteGroup className="ui-menu__section">
            <BranchItem value={CREATE_KEY} icon={<Plus size={14} />} disabled={!!runner.busy} onPick={openCreate} testId="git-branch-create-item">
              {trimmed && !list.exact ? t('gitflow.branch.createNamed', { name: trimmed }) : t('gitflow.branch.create')}
            </BranchItem>
          </AutocompleteGroup>
        </AutocompleteList>
      </Autocomplete>
      {snapshot.error ? (
        <Notice tone="fail" compact className="gitflow-branch__note">
          {t('gitflow.branch.loadFailed', { msg: snapshot.error })}
        </Notice>
      ) : null}
      {runner.busy ? (
        <Notice variant="hint" icon={<Spinner size="xs" />} className="gitflow-branch__note">
          {t('gitflow.branch.switching')}
        </Notice>
      ) : null}
      {failure}
    </div>
  )
}

/* 列表项沿用菜单项的样式：勾、图标、名字和一行说明；不可选时说明换成原因 */
function BranchItem({
  value,
  icon,
  current = false,
  description,
  disabled,
  reason,
  onPick,
  testId,
  children
}: {
  value: string
  icon: ReactNode
  current?: boolean
  description?: string
  disabled: boolean
  reason?: string
  onPick: () => void
  testId?: string
  children: ReactNode
}): ReactElement {
  const shown = disabled && reason != null ? reason : description
  return (
    <AutocompleteItem
      value={value}
      disabled={disabled}
      onClick={onPick}
      data-current={current ? '' : undefined}
      data-testid={testId}
      className={cx(
        'ui-menu__item ui-menu__item--slotted ui-menu__item--checkable',
        description != null && 'ui-menu__item--described',
        reason != null && 'ui-menu__item--explained'
      )}
    >
      <span className="ui-menu__check" aria-hidden="true">
        {current ? <Check size={CONTROL_ICON_SIZE.sm} /> : null}
      </span>
      <span className="ui-menu__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ui-menu__text">
        <span className="ui-menu__label">{children}</span>
        {shown != null ? <span className="ui-menu__desc">{shown}</span> : null}
      </span>
    </AutocompleteItem>
  )
}
