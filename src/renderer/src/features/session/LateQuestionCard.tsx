import { useState, type JSX } from 'react'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, CloseButton, IconButton } from '../../ui'
import { Card, CardChevron, CardControl, CardHead, CardStatus, CardTitle } from '../../ui/Card'
import { Icon } from './Icon'
import { lateAnswerText, useLateQuestions, type LateQuestion } from './late-question'
import { useLateQuestionText } from './late-question-text'

/** 提问卡到点后留下的补答卡：比原卡矮，只留题目和选项，点选项把答案作为一条新消息发出。 */
export function LateQuestionCard({ item }: { item: LateQuestion }): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = useLateQuestionText()
  const drop = useLateQuestions((s) => s.drop)
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  const running = useStore((s) => !!(s.session?.isStreaming || s.session?.isAgentRunning))
  const options = item.confirm ? [t('ui.yes'), t('ui.no')] : item.options

  const reply = (choice: string): void => {
    if (busy) return
    setBusy(true)
    // 不带输入框里的附件；运行中就当插话发
    void useStore.getState().send(lateAnswerText(lang, item.title, choice), undefined, running ? 'steer' : undefined, undefined, []).then((sent) => {
      if (sent) drop(item.id)
      else setBusy(false)
    })
  }
  const writeOwn = (): void => {
    useStore.getState().insertIntoComposer(lateAnswerText(lang, item.title, ''))
    drop(item.id)
  }

  return (
    <Card padding="none" className={`v3-qcard v3-qlate ${open ? '' : 'collapsed'}`} data-testid="v3-late-question" role="group" aria-label={item.title}>
      <CardHead className="v3-qhead">
        <CardStatus tone="muted" icon={<Icon name="clock" size={14} />}>{text.status}</CardStatus>
        <CardTitle className="v3-qtitle v3-qlate-title" title={item.title}>{item.title}</CardTitle>
        <CardControl>
          <IconButton size="sm" aria-label={open ? text.fold : text.unfold} aria-expanded={open} onPress={() => setOpen(!open)} data-testid="v3-late-question-toggle">
            <CardChevron />
          </IconButton>
          <CloseButton aria-label={text.dismiss} onPress={() => drop(item.id)} data-testid="v3-late-question-dismiss" />
        </CardControl>
      </CardHead>
      {open ? (
        <div className="v3-qlate-body">
          <p className="v3-qlate-hint">{text.hint}</p>
          <div className="v3-qlate-options">
            {options.map((option, i) => (
              <Button key={`${i}:${option}`} size="sm" variant="secondary" isDisabled={busy} onPress={() => reply(option)} data-testid={`v3-late-question-option-${i}`}>
                <span className="v3-qlate-option">{option}</span>
              </Button>
            ))}
            {item.freeform || !item.confirm ? (
              <Button size="sm" variant="ghost" isDisabled={busy} icon={<Icon name="edit" size={12} />} onPress={writeOwn} data-testid="v3-late-question-write">
                {text.answer}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Card>
  )
}
