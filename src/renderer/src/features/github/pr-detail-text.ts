import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { PrReviewerState } from './pr-model'

export interface PrDetailText {
  tabs: { summary: string; timeline: string; code: string }
  tabsLabel: string
  repoLink: (repo: string) => string
  prLink: (n: number) => string
  copyCheckout: string
  copied: string
  files: (n: number) => string
  receives: string
  reviewers: string
  labels: string
  description: string
  showDescription: string
  hideDescription: string
  checksSummary: (passed: number, total: number) => string
  checksFailing: (failed: number, total: number) => string
  checksPending: (pending: number, total: number) => string
  noChecks: string
  refresh: string
  merged: (time: string) => string
  closed: (time: string) => string
  commit: string
  reviewer: Record<PrReviewerState, string>
}

const [ZH, EN] = defineLabels<PrDetailText>({
  tabs: {
    summary: ['概要', 'Summary'],
    timeline: ['时间线', 'Timeline'],
    code: ['代码', 'Code'],
  },
  tabsLabel: ['PR 分段', 'Pull request sections'],
  repoLink: [(repo) => `在浏览器打开仓库 ${repo}`, (repo) => `Open repository ${repo} in browser`],
  prLink: [(n) => `在浏览器打开 #${n}`, (n) => `Open #${n} in browser`],
  copyCheckout: ['复制检出命令', 'Copy checkout command'],
  copied: ['已复制', 'Copied'],
  files: [(n) => `${n} 个文件`, (n) => `${n} ${n === 1 ? 'file' : 'files'}`],
  receives: ['接收来自', 'receives changes from'],
  reviewers: ['审阅者', 'Reviewers'],
  labels: ['标签', 'Labels'],
  description: ['描述', 'Description'],
  showDescription: ['展开描述', 'Show description'],
  hideDescription: ['收起描述', 'Hide description'],
  checksSummary: [(passed, total) => `检查 ${passed}/${total} 通过`, (passed, total) => `${passed}/${total} checks passed`],
  checksFailing: [(failed, total) => `${failed}/${total} 项检查失败`, (failed, total) => `${failed}/${total} checks failing`],
  checksPending: [(pending, total) => `${pending}/${total} 项检查进行中`, (pending, total) => `${pending}/${total} checks pending`],
  noChecks: ['没有检查', 'No checks'],
  refresh: ['刷新', 'Refresh'],
  merged: [(time) => `合并于 ${time}`, (time) => `Merged ${time}`],
  closed: [(time) => `关闭于 ${time}`, (time) => `Closed ${time}`],
  commit: ['提交', 'Commit'],
  reviewer: {
    approved: ['已批准', 'Approved'],
    changes: ['要求修改', 'Changes requested'],
    commented: ['已评论', 'Commented'],
    pending: ['待审阅', 'Pending'],
    dismissed: ['已撤销', 'Dismissed'],
  }
})

export function prDetailText(lang: Lang): PrDetailText {
  return lang === 'en-US' ? EN : ZH
}
