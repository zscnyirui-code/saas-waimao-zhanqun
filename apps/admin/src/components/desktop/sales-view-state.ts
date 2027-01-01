// 纯函数视图状态解析、筛选与排序模块（无 'use client'，供 RSC 页面与客户端工作台共用，防止 RSC 边界报错）
import type { InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
import type { ReactNode } from 'react'
import type { SortDirection } from '@/components/ui/sortable-header'

export type DesktopViewState = 'loading' | 'empty' | 'error'

export type InquiryStatus = 'new' | 'processing' | 'quoted' | 'negotiating' | 'won' | 'spam'
export type InquiryStatusFilter = 'all' | InquiryStatus

export type CustomerStage = 'active' | 'newLead' | 'won' | 'lost' | 'dormant' | 'blocked'
export type CustomerStageFilter = 'all' | CustomerStage
export type CustomerSortKey = 'company' | 'contact' | 'country' | 'inquiries' | 'revenue' | 'lastInteraction'

export type QuoteTabKey = 'quotes' | 'proforma' | 'payments' | 'reconciliation' | 'disputes'
export type QuoteStatus = 'draft' | 'sent' | 'viewed' | 'accepted' | 'expired' | 'superseded' | 'withdrawn'
export type QuoteSortKey = 'code' | 'buyer' | 'amount' | 'validUntil' | 'status'

export interface DesktopInquiryRow {
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  /** The number the buyer of a website inquiry was shown */
  readonly reference?: string
  readonly insight?: InquiryInsight
  readonly newBuyerMessage?: boolean
  /** Held for review: neither spam nor open for replies */
  readonly quarantined?: boolean
  /** Listed under In progress, labelled as lost */
  readonly lost?: boolean
  /** Linked to a saved customer */
  readonly hasCustomer?: boolean
  /** The buyer's data was erased: nothing can be replied */
  readonly buyerErased?: boolean
  id: string
  buyerName: string
  company: string
  country: string
  summary: string
  status: InquiryStatus
  mine: boolean
  /** a member has it, me or a colleague */
  assigned?: boolean
  /** the colleague who holds it, when the server named them */
  assigneeName?: string
  receivedLabel: ReactNode
  channel: string
  email: string
  phone: string
  shippingAddress?: string
  preferredCallTime?: string
  source: string
  history: string
  owner: string
}

export interface DesktopCustomerRow {
  id: string
  /** Saved contacts only: their deals. A row derived from a deal has that deal's id as its own. */
  dealIds?: readonly string[]
  company: string
  /** The Company column; empty when the buyer gave none. Without it `company` is shown. */
  companyName?: string
  contact: string
  email: string
  country: string
  domain: string
  inquiriesCount: number
  revenueAmount: number
  revenueDisplay: string
  /** the currencies behind revenueDisplay; money of different currencies cannot be ordered */
  revenueCurrencies?: readonly string[]
  /** quote numbers accepted out of those sent; null when there are none or the member may not read quotes */
  acceptance?: { accepted: number; sent: number } | null
  /** other records that may be the same customer, to compare before merging */
  duplicates?: readonly { id: string; contactName: string; company: string; email: string }[]
  /** how many there are; `duplicates` holds the first few */
  duplicateCount?: number
  lastInteraction: string
  stage: CustomerStage
  tag: string
  source: string
  owner: string
}

export interface DesktopQuoteRow {
  /** The payment request this row opens, when it has one. */
  paymentRequestId?: string | undefined
  id: string
  code: string
  buyer: string
  amountValue: number
  amountDisplay: string
  validUntil: string
  status: QuoteStatus
  /** A draft waiting for someone to approve it */
  awaitingApproval?: boolean
  sentBack?: boolean
  paymentStatus: string
  tab: QuoteTabKey
  readonly sentBackReason?: string
}

export interface SortState<K extends string> {
  key: K
  direction: SortDirection
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function parseDesktopViewState(raw?: string | string[]): DesktopViewState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'error') return value
  return 'empty'
}

/** 遵循 MWG sortable-table：首次点击按升序，再次点击切换降序，换列重置升序 */
export function nextSortState<K extends string>(current: SortState<K>, clicked: K): { key: K; direction: 'asc' | 'desc' } {
  if (current.key === clicked && current.direction === 'asc') {
    return { key: clicked, direction: 'desc' }
  }
  return { key: clicked, direction: 'asc' }
}

export function filterInquiryRows(rows: readonly DesktopInquiryRow[], filter: InquiryStatusFilter, mineOnly: boolean): DesktopInquiryRow[] {
  return rows.filter((row) => {
    if (filter !== 'all' && row.status !== filter) return false
    if (mineOnly && !row.mine) return false
    return true
  })
}

export function filterCustomerRows(rows: readonly DesktopCustomerRow[], stage: CustomerStageFilter): DesktopCustomerRow[] {
  if (stage === 'all') return [...rows]
  return rows.filter((row) => row.stage === stage)
}

export function sortCustomerRows(rows: readonly DesktopCustomerRow[], sort: SortState<CustomerSortKey>): DesktopCustomerRow[] {
  if (sort.direction === 'none') return [...rows]
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case 'company':
        return factor * collator.compare(a.companyName ?? a.company, b.companyName ?? b.company)
      case 'contact':
        return factor * collator.compare(a.contact, b.contact)
      case 'country':
        return factor * collator.compare(a.country, b.country)
      case 'inquiries':
        return factor * (a.inquiriesCount - b.inquiriesCount)
      case 'revenue':
        return factor * (a.revenueAmount - b.revenueAmount)
      case 'lastInteraction':
        return factor * collator.compare(a.lastInteraction, b.lastInteraction)
      default:
        return 0
    }
  })
}

export function sortQuoteRows(rows: readonly DesktopQuoteRow[], sort: SortState<QuoteSortKey>): DesktopQuoteRow[] {
  if (sort.direction === 'none') return [...rows]
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case 'code':
        return factor * collator.compare(a.code, b.code)
      case 'buyer':
        return factor * collator.compare(a.buyer, b.buyer)
      case 'amount':
        return factor * (a.amountValue - b.amountValue)
      case 'validUntil':
        return factor * collator.compare(a.validUntil, b.validUntil)
      case 'status':
        return factor * collator.compare(a.status, b.status)
      default:
        return 0
    }
  })
}
