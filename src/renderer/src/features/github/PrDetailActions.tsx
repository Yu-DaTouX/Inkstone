import { useState, type ReactElement } from 'react'
import { Bot, ChevronDown, GitMerge, MessageSquareText, MoreHorizontal, Pencil, Trash2 } from '../../ui/icons'
import {
  Badge,
  Button,
  MiddleTruncate,
  Notice
} from '../../ui'
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../ui-coss/menu'
import { Button as CossButton } from '../../ui-coss/button'
import { Textarea } from '../../ui-coss/textarea'
import { CheckboxField, ConfirmDialog, FormDialog, FormDialogBody, FormDialogFooter, FormDialogText, SegmentedChoice } from '../../ui-coss/form-dialogs'
import { useStore } from '../../state/store'
import type { PrDetail } from './pr-model'
import {
  agentPrompt,
  failedChecksOf,
  inlineCommentsOf,
  mergeVerdict,
  removePendingComment,
  updatePendingComment,
  type AgentTask,
  type PendingComment,
  type PrMergeMethod
} from './pr-actions-model'
import type { PrActionText } from './pr-action-text'
import { PrActionStatus, type PrActionController } from './PrActionStatus'
import { MarkdownEditor } from './PrEditors'

type Confirm = 'merge' | 'close' | 'delete-branch' | 'checkout' | null

export interface PrActionBarProps {
  cwd: string
  detail: PrDetail
  text: PrActionText
  action: PrActionController
  pending: PendingComment[]
  onPendingChange: (next: PendingComment[]) => void
  onRefresh: () => void
}

export function PrActionBar({ cwd, detail, text, action, pending, onPendingChange, onRefresh }: PrActionBarProps): ReactElement {
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [method, setMethod] = useState<PrMergeMethod>('squash')
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [autoMergeChoice, setAutoMergeChoice] = useState(false)
  const verdict = mergeVerdict(detail)
  const open = detail.state === 'open' || detail.state === 'draft'
  const autoMerge = !verdict.canMerge || autoMergeChoice
  const mergeAllowed = verdict.canMerge || verdict.canAutoMerge
  const busy = action.busy
  const reasons = verdict.blockers.map((item) => text.status.blockers[item])
  const mergeHint = !open || verdict.blockers.includes('conflict')
    ? ''
    : detail.mergeable === 'unknown' || detail.mergeState === 'UNKNOWN'
      ? text.status.mergeableUnknown
      : detail.mergeState === 'UNSTABLE' || detail.mergeState === 'HAS_HOOKS'
        ? text.status.mergeState[detail.mergeState]
        : ''
  const notes = mergeHint ? [...reasons, mergeHint] : reasons

  const handOff = (task: AgentTask): void => {
    const prompt = agentPrompt(task, detail, text.agent.prompt)
    const store = useStore.getState()
    store.insertIntoComposer(prompt)
    store.notify('info', text.agent.inserted)
  }

  const runMore = (key: string): void => {
    if (busy) return
    if (key === 'ready') void action.run({ kind: 'ready', number: detail.number })
    else if (key === 'draft') void action.run({ kind: 'draft', number: detail.number })
    else if (key === 'reopen') void action.run({ kind: 'reopen', number: detail.number })
    else if (key === 'close' || key === 'delete-branch' || key === 'checkout') setConfirm(key)
  }

  return (
    <div className="gh-pr-act__bar" data-testid="gh-pr-actions">
      {open ? (
        <Button
          size="sm"
          variant="primary"
          icon={<GitMerge size={14} aria-hidden />}
          isDisabled={!mergeAllowed || busy}
          tooltip={mergeAllowed && !busy && reasons.length ? reasons.join('；') : undefined}
          title={!mergeAllowed && reasons.length ? reasons.join('；') : undefined}
          onPress={() => {
            setAutoMergeChoice(!verdict.canMerge)
            setConfirm('merge')
          }}
          data-testid="gh-pr-merge"
        >
          {verdict.canMerge || !verdict.canAutoMerge ? text.status.merge : text.status.mergeAuto}
        </Button>
      ) : null}
      {open ? (
        <Button
          size="sm"
          variant="secondary"
          icon={<MessageSquareText size={14} aria-hidden />}
          isDisabled={busy}
          onPress={() => setReviewOpen(true)}
          data-testid="gh-pr-review-open"
        >
          {text.review.open}
          {pending.length ? <Badge tone="accent">{pending.length}</Badge> : null}
        </Button>
      ) : null}
      <Menu>
        <MenuTrigger render={<CossButton size="2xs" variant="ghost" data-testid="gh-pr-agent" />}>
          <Bot size={14} aria-hidden />
          {text.agent.menu}
          <ChevronDown size={12} className="size-3" aria-hidden />
        </MenuTrigger>
        <MenuPopup aria-label={text.agent.menu}>
          <MenuItem id="explain" description={text.agent.explainHint} data-testid="gh-pr-agent-explain" onClick={() => handOff('explain')}>
            {text.agent.explain}
          </MenuItem>
          <MenuItem
            id="fix-checks"
            description={text.agent.fixChecksHint}
            disabled={failedChecksOf(detail.checkItems).length === 0}
            disabledReason={text.agent.fixChecksNone}
            trailingValue={failedChecksOf(detail.checkItems).length ? <Badge tone="fail">{failedChecksOf(detail.checkItems).length}</Badge> : undefined}
            data-testid="gh-pr-agent-fix"
            onClick={() => handOff('fix-checks')}
          >
            {text.agent.fixChecks}
          </MenuItem>
          <MenuItem id="respond-reviews" description={text.agent.respondHint} data-testid="gh-pr-agent-respond" onClick={() => handOff('respond-reviews')}>
            {text.agent.respond}
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Menu>
        <MenuTrigger
          disabled={busy}
          render={<CossButton size="icon-2xs" variant="ghost" aria-label={text.status.more} title={text.status.more} data-testid="gh-pr-more" />}
        >
          <MoreHorizontal size={14} aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end" aria-label={text.status.more}>
          {detail.state === 'draft' ? <MenuItem id="ready" onClick={() => runMore('ready')}>{text.status.ready}</MenuItem> : null}
          {detail.state === 'open' ? <MenuItem id="draft" onClick={() => runMore('draft')}>{text.status.toDraft}</MenuItem> : null}
          {detail.state === 'closed' ? <MenuItem id="reopen" onClick={() => runMore('reopen')}>{text.status.reopen}</MenuItem> : null}
          <MenuItem id="checkout" data-testid="gh-pr-checkout-local" onClick={() => runMore('checkout')}>{text.status.checkout}</MenuItem>
          {open || detail.state === 'merged' || detail.state === 'closed' ? <MenuSeparator /> : null}
          {open ? (
            <MenuItem id="close" tone="danger" data-testid="gh-pr-close" onClick={() => runMore('close')}>
              {text.status.close}
            </MenuItem>
          ) : null}
          {detail.state === 'merged' || detail.state === 'closed' ? (
            <MenuItem id="delete-branch" tone="danger" data-testid="gh-pr-delete-branch" onClick={() => runMore('delete-branch')}>
              {text.status.deleteBranchAction}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {open && notes.length ? (
        <ul className="gh-pr-act__reasons ui-meta-text" data-testid="gh-pr-merge-reasons" data-merge-state={detail.mergeState || undefined}>
          {notes.map((reason) => (
            <li key={reason} data-tone={reason === text.status.blockers.conflict ? 'fail' : undefined}>{reason}</li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        isOpen={confirm === 'merge'}
        onOpenChange={(value) => (value ? undefined : setConfirm(null))}
        title={text.status.mergeTitle(detail.number)}
        description={text.status.mergeBody(detail.head, detail.base)}
        tone="danger"
        size="md"
        confirmLabel={autoMerge ? text.status.mergeAuto : text.status.mergeConfirm}
        isConfirmDisabled={busy || (!verdict.canMerge && !verdict.canAutoMerge)}
        confirmTestId="gh-pr-merge-confirm"
        data-testid="gh-pr-merge-dialog"
        onConfirm={() => {
          void action.run({ kind: 'merge', number: detail.number, method, autoMerge, deleteBranch, confirmed: true })
        }}
      >
        <div className="gh-pr-act__form">
          <div className="gh-pr-act__radio">
            <SegmentedChoice<PrMergeMethod>
              label={text.status.method}
              value={method}
              onChange={setMethod}
              fill
              options={(['squash', 'merge', 'rebase'] as const).map((item) => ({ value: item, label: text.status.methods[item], testId: `gh-pr-merge-method-${item}` }))}
            />
            <FormDialogText className="text-xs">{text.status.methodHint[method]}</FormDialogText>
          </div>
          <CheckboxField checked={deleteBranch} onChange={setDeleteBranch} testId="gh-pr-merge-delete-branch">
            {text.status.deleteBranch}
          </CheckboxField>
          <CheckboxField
            checked={autoMerge}
            disabled={!verdict.canMerge || !verdict.canAutoMerge}
            onChange={setAutoMergeChoice}
            testId="gh-pr-merge-auto"
          >
            {text.status.autoMerge}
          </CheckboxField>
          {autoMerge ? <span className="gh-pr-act__hint ui-meta-text">{text.status.autoMergeHint}</span> : null}
          {reasons.length ? (
            <Notice tone="ask" compact>
              {reasons.join('；')}
            </Notice>
          ) : null}
          {mergeHint ? <span className="gh-pr-act__hint ui-meta-text">{mergeHint}</span> : null}
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={confirm === 'close'}
        onOpenChange={(value) => (value ? undefined : setConfirm(null))}
        title={text.status.closeTitle(detail.number)}
        description={text.status.closeBody}
        tone="danger"
        confirmLabel={text.status.closeConfirm}
        isConfirmDisabled={busy}
        confirmTestId="gh-pr-close-confirm"
        onConfirm={() => {
          void action.run({ kind: 'close', number: detail.number, confirmed: true })
        }}
      />
      <ConfirmDialog
        isOpen={confirm === 'delete-branch'}
        onOpenChange={(value) => (value ? undefined : setConfirm(null))}
        title={text.status.deleteTitle(detail.head)}
        description={text.status.deleteBody}
        tone="danger"
        confirmLabel={text.status.deleteConfirm}
        isConfirmDisabled={busy}
        confirmTestId="gh-pr-delete-confirm"
        onConfirm={() => {
          void action.run({ kind: 'delete-branch', number: detail.number, confirmed: true })
        }}
      />
      <ConfirmDialog
        isOpen={confirm === 'checkout'}
        onOpenChange={(value) => (value ? undefined : setConfirm(null))}
        title={text.status.checkoutTitle(detail.number)}
        description={text.status.checkoutBody}
        confirmLabel={text.status.checkoutConfirm}
        isConfirmDisabled={busy}
        confirmTestId="gh-pr-checkout-confirm"
        onConfirm={() => {
          void action.run({ kind: 'checkout', number: detail.number })
        }}
      />
      {reviewOpen ? (
        <PrReviewDialog
          cwd={cwd}
          detail={detail}
          text={text}
          action={action}
          pending={pending}
          onPendingChange={onPendingChange}
          onClose={() => setReviewOpen(false)}
          onRefresh={onRefresh}
        />
      ) : null}
    </div>
  )
}

type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

export interface PrReviewDialogProps {
  cwd: string
  detail: PrDetail
  text: PrActionText
  action: PrActionController
  pending: PendingComment[]
  onPendingChange: (next: PendingComment[]) => void
  onClose: () => void
  onRefresh: () => void
}

export function PrReviewDialog({ cwd, detail, text, action, pending, onPendingChange, onClose, onRefresh }: PrReviewDialogProps): ReactElement {
  const [event, setEvent] = useState<ReviewEvent>('COMMENT')
  const [body, setBody] = useState('')
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null)
  const [touched, setTouched] = useState(false)
  const busy = action.busy
  const needsText = event !== 'APPROVE' && !body.trim() && !pending.length

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (needsText || busy) return
    const result = await action.run({ kind: 'review', number: detail.number, event, body, comments: inlineCommentsOf(pending) })
    if (result?.ok) {
      onPendingChange([])
      onClose()
    }
  }

  return (
    <FormDialog title={text.review.title(detail.number)} busy={busy} onClose={onClose} dismissible size="lg" testId="gh-pr-review-dialog">
      <FormDialogBody>
        <SegmentedChoice<ReviewEvent>
          label={text.review.event}
          value={event}
          onChange={setEvent}
          fill
          options={(['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const).map((item) => ({ value: item, label: text.review.events[item], testId: `gh-pr-review-event-${item}` }))}
        />
        <MarkdownEditor
          label={text.review.body}
          value={body}
          onChange={setBody}
          text={text.edit}
          cwd={cwd}
          placeholder={text.review.bodyPlaceholder}
          rows={5}
          isDisabled={busy}
          testId="gh-pr-review-body"
        />
        {touched && needsText ? (
          <Notice tone="ask" compact>
            {text.review.bodyRequired}
          </Notice>
        ) : null}
        <section className="gh-pr-act__pending" aria-label={text.review.pending(pending.length)}>
          <h3 className="gh-prd__heading">{text.review.pending(pending.length)}</h3>
          {pending.length ? (
            <ul className="gh-pr-act__pending-list" data-testid="gh-pr-pending-list">
              {pending.map((item) => (
                <li key={item.id} className="gh-pr-act__pending-item">
                  <div className="gh-pr-act__pending-head">
                    <MiddleTruncate className="gh-pr-act__pending-where ui-num" value={item.path} />
                    <span className="ui-meta-text">{text.review.pendingLine(item.startLine || item.line, item.line, item.side)}</span>
                    <CossButton
                      size="icon-sm"
                      variant="ghost"
                      aria-label={text.review.pendingEdit}
                      title={text.review.pendingEdit}
                      disabled={busy}
                      onClick={() => setEditing({ id: item.id, body: item.body })}
                    >
                      <Pencil aria-hidden />
                    </CossButton>
                    <CossButton
                      size="icon-sm"
                      variant="ghost"
                      aria-label={text.review.pendingDelete}
                      title={text.review.pendingDelete}
                      disabled={busy}
                      onClick={() => onPendingChange(removePendingComment(pending, item.id))}
                      data-testid="gh-pr-pending-delete"
                    >
                      <Trash2 aria-hidden />
                    </CossButton>
                  </div>
                  {editing?.id === item.id ? (
                    <div className="gh-pr-act__form">
                      <Textarea aria-label={text.review.pendingEdit} value={editing.body} onChange={(event) => setEditing({ id: item.id, body: event.currentTarget.value })} rows={3} autoFocus />
                      <div className="gh-pr-act__footer">
                        <CossButton size="sm" variant="ghost" onClick={() => setEditing(null)}>
                          {text.edit.cancel}
                        </CossButton>
                        <CossButton
                          size="sm"
                          onClick={() => {
                            onPendingChange(updatePendingComment(pending, item.id, editing.body))
                            setEditing(null)
                          }}
                        >
                          {text.review.pendingSave}
                        </CossButton>
                      </div>
                    </div>
                  ) : (
                    <p className="gh-pr-act__pending-body">{item.body}</p>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <PrActionStatus controller={action} text={text.result} onRefresh={onRefresh} />
      </FormDialogBody>
      <FormDialogFooter>
        <CossButton variant="ghost" onClick={onClose} disabled={busy}>
          {text.edit.cancel}
        </CossButton>
        <CossButton
          variant={event === 'REQUEST_CHANGES' ? 'destructive-outline' : 'default'}
          onClick={() => void submit()}
          loading={busy}
          data-testid="gh-pr-review-submit"
        >
          {text.review.submit}
        </CossButton>
      </FormDialogFooter>
    </FormDialog>
  )
}
