import type { QuotaResumes } from './quota-resume'

// 设置和会话变更也会在没有桌面调度器的辅助进程中运行。
export let quotaResumes: QuotaResumes | undefined

export function bindQuotaResumes(service: QuotaResumes): void {
  quotaResumes = service
}
