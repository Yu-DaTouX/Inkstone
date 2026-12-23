import type { ReactElement } from 'react'
import { Button, TextArea } from '../../ui'
import { MessageSquare } from '../../ui/icons'
import type { LineCommentRange } from './code-line-comment'
import './line-comment.css'

export interface LineCommentLabels {
  commentOnLine: string
  commentOnLines: string
  commentPlaceholder: string
  commentHint: string
  commentSave: string
  commentCancel: string
  commentCancelText: string
}

export function lineCommentLabel(labels: LineCommentLabels, range: LineCommentRange): string {
  return range.start === range.end
    ? labels.commentOnLine.replace('{line}', String(range.start))
    : labels.commentOnLines.replace('{start}', String(range.start)).replace('{end}', String(range.end))
}

export function LineCommentCard({
  range,
  body,
  note,
  labels,
  onChange,
  onSave,
  onCancel
}: {
  range: LineCommentRange
  body: string
  note?: string
  labels: LineCommentLabels
  onChange: (body: string) => void
  onSave: () => void
  onCancel: () => void
}): ReactElement {
  const label = lineCommentLabel(labels, range)
  return (
    <div className="v3-line-comment" data-testid="v3-code-comment" onMouseDown={(event) => event.stopPropagation()}>
      <div className="v3-line-comment-head">
        <MessageSquare size={12} aria-hidden />
        <span>{label}</span>
        {note ? <span className="v3-line-comment-hint">{note}</span> : null}
      </div>
      <TextArea
        className="v3-line-comment-field"
        textAreaClassName="v3-line-comment-input"
        size="sm"
        aria-label={label}
        placeholder={labels.commentPlaceholder}
        value={body}
        rows={2}
        autoFocus
        onChange={onChange}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onCancel()
            return
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
            event.preventDefault()
            event.stopPropagation()
            if (body.trim()) onSave()
          }
        }}
      />
      <div className="v3-line-comment-foot">
        <span className="v3-line-comment-hint">{labels.commentHint}</span>
        <Button size="xs" variant="ghost" aria-label={labels.commentCancel} onPress={onCancel}>
          {labels.commentCancelText}
        </Button>
        <Button size="xs" variant="primary" isDisabled={!body.trim()} onPress={onSave}>
          {labels.commentSave}
        </Button>
      </div>
    </div>
  )
}
