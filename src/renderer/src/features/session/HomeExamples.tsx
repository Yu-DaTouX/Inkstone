import type { JSX } from 'react'
import { BookOpen, FolderOpen, PenLine, type LucideIcon } from '../../ui/icons'
import { BareButton } from '../../ui'
import { useStore } from '../../state/store'
import { defineLabels } from '../../i18n/define-labels'

const [ZH, EN] = defineLabels({
  label: ['试试这样开始', 'Try starting with'],
  folder: ['把这个文件夹里的文件按类型整理好', 'Sort the files in this folder by type'],
  explain: ['讲讲这个项目是做什么的', 'Explain what this project does'],
  draft: ['帮我起草一封请假邮件', 'Draft a leave-request email for me']
})

const ICONS: readonly [LucideIcon, 'folder' | 'explain' | 'draft'][] = [
  [FolderOpen, 'folder'],
  [BookOpen, 'explain'],
  [PenLine, 'draft']
]

export function HomeExamples({ lang, fresh }: { lang: 'zh-CN' | 'en-US'; fresh: boolean }): JSX.Element {
  const copy = lang === 'en-US' ? EN : ZH
  const pick = (text: string): void => {
    const state = useStore.getState()
    const provider = state.session?.model?.provider
    // 还没连模型时填进去也发不出去，先带去接模型；Antigravity 不经 pi 模型表，看会话当前的提供方
    if (state.models.length === 0 && (!provider || provider === 'unknown')) {
      state.openSettings('models')
      return
    }
    useStore.setState({ editorInject: { text, mode: 'replace' } })
  }
  return (
    <section className="v3-home-examples" aria-label={copy.label} data-enter={fresh ? '' : undefined} data-testid="v3-home-examples">
      {ICONS.map(([Icon, key]) => (
        <BareButton key={key} className="v3-home-example" onPress={() => pick(copy[key])} data-testid="v3-home-example">
          <Icon size={16} aria-hidden="true" className="v3-home-example-icon" />
          <span className="v3-home-example-text">{copy[key]}</span>
        </BareButton>
      ))}
    </section>
  )
}
