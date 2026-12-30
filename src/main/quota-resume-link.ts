import type { QuotaResumes } from './quota-resume'

// Settings and session mutations also run in helpers without a desktop scheduler.
export let quotaResumes: QuotaResumes | undefined

export function bindQuotaResumes(service: QuotaResumes): void {
  quotaResumes = service
}
