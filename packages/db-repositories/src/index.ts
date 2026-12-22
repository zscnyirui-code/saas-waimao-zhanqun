// @platform/db-repositories 统一装配入口：连接真实 @platform/db（PGlite / Bridge / PostgreSQL + RLS）。

import type { Db } from '@platform/db'
import { createFactRepositories } from './fact-repo.ts'
import { createSiteAndInquiryRepositories } from './site-and-inquiry-repo.ts'
import { createTenantAndAuditRepositories } from './tenant-and-audit-repo.ts'
import type { PgDatabaseRepositories } from './types.ts'

export { createPgBrandVoiceRepository, type PgBrandVoice, type PgBrandVoicePreset } from './brand-voice-repo.ts'
export * from './extended-sql-repos.ts'
export { acceptFooterReportInDb } from './footer-report-intake.ts'
export { autoAssignInquiryInDb } from './inquiry-auto-assignment.ts'
export {
  type InvoiceRefDocType,
  listMerchantInvoiceRefsInDb,
  type MerchantInvoiceRefItem,
} from './invoice-refs.ts'
export * from './local-demo-seed.ts'
export * from './member-invite.ts'
export * from './merchant-ticket-create.ts'
export * from './notification-preference.ts'
export { confirmOnboardingMarkets, type OnboardingMarketsSelection } from './onboarding-markets.ts'
export * from './ops-dispute-evidence-repo.ts'
export * from './ops-staff-auth-factor-repo.ts'
export {
  createOwnInquiryQuoteDraftInDb,
  type OwnInquiryQuoteDraftSummary,
  type ReadOwnInquiryQuoteDraftInput,
  readOwnInquiryQuoteDraftInDb,
} from './own-inquiry-quote-draft.ts'
export { acceptPublicInquiryInDb, type PublicInquirySubmission, type PublicInquiryTarget } from './public-inquiry-intake.ts'
export {
  type PublicQuoteLineView,
  type PublicQuotePaymentRequestView,
  type PublicQuoteReadTarget,
  type PublicQuoteViewRecord,
  readPublicQuoteByTokenInDb,
} from './public-quote-read.ts'
export * from './referral.ts'
export {
  type AssignOrdinaryTicketFirstResponseDueInput,
  type AssignOrdinaryTicketFirstResponseDueResult,
  assignOrdinaryTicketFirstResponseDueInDb,
  computeOneWorkingDayDueAt,
  type TicketWorkingCalendar,
  type TicketWorkingHours,
} from './support-ticket-first-due.ts'
export { createTranslationMemoryRepository } from './translation-memory-repo.ts'
export * from './types.ts'

export function createPgDatabaseRepositories(db: Db): PgDatabaseRepositories {
  return {
    ...createTenantAndAuditRepositories(db),
    ...createFactRepositories(db),
    ...createSiteAndInquiryRepositories(db),
  }
}
