import { useEffect, useRef, useState, type ReactElement } from 'react'
import { GitPullRequestCreate } from '../../ui/icons'
import { Button, IconButton, Notice, Spinner } from '../../ui'
import { Button as CossButton } from '../../ui-coss/button'
import { CheckboxField, FormDialog, FormDialogBody, FormDialogFooter, FormField, SwitchField } from '../../ui-coss/form-dialogs'
import { useI18n } from '../../i18n'
import type { Lang } from '../../i18n'
import { openPanelSurface } from '../workbench/panel-actions'
import { pullRequestSurface } from '../../state/right-panel'
import { createDefaults, createProblem, type CreateDefaults, type CreateDraft } from './pr-actions-model'
import { prActionText } from './pr-action-text'
import { PrActionStatus, usePrAction } from './PrActionStatus'
import { MarkdownEditor } from './PrEditors'
import './pr-actions.css'

export interface CreatePullRequestDialogProps {
  cwd: string
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  lang?: Lang
}

const EMPTY: CreateDraft = { title: '', body: '', base: '', head: '', draft: false, pushFirst: false }

export function CreatePullRequestDialog({ cwd, isOpen, onOpenChange, lang }: CreatePullRequestDialogProps): ReactElement | null {
  const { lang: uiLang } = useI18n()
  const text = prActionText(lang ?? uiLang)
  const [loading, setLoading] = useState(false)
  const [defaults, setDefaults] = useState<CreateDefaults | null>(null)
  const [draft, setDraft] = useState<CreateDraft>(EMPTY)
  const [touched, setTouched] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const edited = useRef(false)
  const seenRefresh = useRef(0)
  const action = usePrAction(cwd, (_request, result) => {
    if (typeof result.number !== 'number') return
    onOpenChange(false)
    openPanelSurface(pullRequestSurface(result.number, { title: draft.title.trim(), state: draft.draft ? 'draft' : 'open' }))
  })

  useEffect(() => {
    if (!isOpen) return undefined
    let alive = true
    if (seenRefresh.current === refresh) edited.current = false
    seenRefresh.current = refresh
    setLoading(true)
    setTouched(false)
    action.reset()
    const git = window.yan?.git
    const github = window.yan?.github
    void (async () => {
      try {
        const [state, remote] = await Promise.all([
          git ? git.state(cwd) : Promise.resolve({ repo: null }),
          github ? github.createDefaults(cwd).catch(() => null) : Promise.resolve(null)
        ])
        const changes =
          remote?.defaultBranch || !git ? null : await git.changes(cwd, { scope: { kind: 'branch' }, patches: false }).catch(() => null)
        if (!alive) return
        const repo = state.repo
        const branch = remote?.currentBranch ?? repo?.branch ?? null
        const next = createDefaults({
          branch,
          detached: !branch,
          baseRef: changes?.baseRef ?? null,
          defaultBranch: remote?.defaultBranch ?? null,
          lastCommit: remote?.latestCommit ?? null,
          upstream: repo?.upstream ?? null,
          unpushed: repo?.unpushedCount ?? null
        })
        setDefaults(next)
        setDraft((prev) => ({ title: edited.current ? prev.title : next.title, body: edited.current ? prev.body : next.body, base: next.base, head: next.head, draft: edited.current ? prev.draft : false, pushFirst: next.pushFirst }))
      } catch {
        if (alive) setDefaults(createDefaults({ branch: null, detached: true, baseRef: null, upstream: null, unpushed: null }))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [cwd, isOpen, refresh])

  const problem = createProblem(draft)
  const blocked = defaults?.blocked ?? null
  const busy = action.busy
  const set = (patch: Partial<CreateDraft>): void => {
    if ('title' in patch || 'body' in patch) edited.current = true
    setDraft((prev) => ({ ...prev, ...patch }))
  }

  const submit = (): void => {
    setTouched(true)
    if (problem || blocked || busy) return
    void action.run({
      kind: 'create',
      title: draft.title.trim(),
      body: draft.body,
      base: draft.base.trim(),
      head: draft.head.trim(),
      draft: draft.draft,
      ...(draft.pushFirst ? { pushFirst: { setUpstream: true } } : {})
    })
  }

  if (!isOpen) return null
  return (
    <FormDialog title={text.create.title} busy={busy} onClose={() => onOpenChange(false)} dismissible testId="gh-pr-create">
      <FormDialogBody>
        {loading ? (
          <Notice variant="hint" icon={<Spinner size="xs" />}>
            {text.create.loading}
          </Notice>
        ) : null}
        {blocked === 'default-branch' ? (
          <Notice tone="ask" compact data-testid="gh-pr-create-blocked">
            {text.create.blockedDefault(defaults?.head ?? '')}
          </Notice>
        ) : null}
        {blocked === 'detached' && !loading ? (
          <Notice tone="ask" compact data-testid="gh-pr-create-blocked">
            {text.create.blockedDetached}
          </Notice>
        ) : null}
        {blocked && !loading ? null : (
          <>
            <FormField
              label={text.create.titleField}
              placeholder={text.create.titlePlaceholder}
              value={draft.title}
              onChange={(value) => set({ title: value })}
              error={touched && problem === 'title' ? text.create.problem.title : undefined}
              disabled={busy}
              autoFocus
              onEnter={submit}
              data-testid="gh-pr-create-title"
            />
            <div className="gh-pr-act__branches">
              <FormField
                label={text.create.base}
                value={draft.base}
                onChange={(value) => set({ base: value })}
                hint={defaults?.baseSource === 'fallback' ? text.create.baseHint.fallback : undefined}
                error={touched && (problem === 'base' || problem === 'same') ? (problem === 'same' ? text.create.problem.same : text.create.problem.base) : undefined}
                disabled={busy}
                mono
                onEnter={submit}
                data-testid="gh-pr-create-base"
              />
              <FormField label={text.create.head} value={draft.head} onChange={() => undefined} readOnly mono data-testid="gh-pr-create-head" />
            </div>
            <MarkdownEditor
              label={text.create.body}
              value={draft.body}
              onChange={(value) => set({ body: value })}
              text={text.edit}
              cwd={cwd}
              placeholder={text.create.bodyPlaceholder}
              rows={7}
              isDisabled={busy}
              testId="gh-pr-create-body"
            />
            <div className="gh-pr-act__options">
              <SwitchField checked={draft.draft} onChange={(value) => set({ draft: value })} disabled={busy} testId="gh-pr-create-draft">
                {text.create.draft}
              </SwitchField>
              <CheckboxField checked={draft.pushFirst} onChange={(value) => set({ pushFirst: value })} disabled={busy} testId="gh-pr-create-push">
                {text.create.pushFirst}
              </CheckboxField>
            </div>
          </>
        )}
        <PrActionStatus controller={action} text={text.result} onRefresh={() => setRefresh((value) => value + 1)} />
      </FormDialogBody>
      <FormDialogFooter>
        <CossButton variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
          {text.create.cancel}
        </CossButton>
        <CossButton disabled={!!blocked || loading} loading={busy} onClick={submit} data-testid="gh-pr-create-submit">
          {text.create.submit}
        </CossButton>
      </FormDialogFooter>
    </FormDialog>
  )
}

export interface CreatePullRequestButtonProps {
  cwd: string
  lang?: Lang
  variant?: 'icon' | 'button'
}

export function CreatePullRequestButton({ cwd, lang, variant = 'icon' }: CreatePullRequestButtonProps): ReactElement {
  const { lang: uiLang } = useI18n()
  const text = prActionText(lang ?? uiLang)
  const [open, setOpen] = useState(false)
  return (
    <>
      {variant === 'icon' ? (
        <IconButton size="sm" aria-label={text.create.open} onPress={() => setOpen(true)} data-testid="gh-pr-create-open">
          <GitPullRequestCreate size={14} aria-hidden />
        </IconButton>
      ) : (
        <Button size="sm" variant="secondary" icon={<GitPullRequestCreate size={14} aria-hidden />} onPress={() => setOpen(true)} data-testid="gh-pr-create-open">
          {text.create.open}
        </Button>
      )}
      {open ? <CreatePullRequestDialog cwd={cwd} lang={lang} isOpen={open} onOpenChange={setOpen} /> : null}
    </>
  )
}
