export type JitReadOnlyState = 'unrequested' | 'pending_approval' | 'authorized'

export function parseJitState(raw: string | string[] | undefined): JitReadOnlyState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'pending_approval' || value === 'authorized') return value
  return 'unrequested'
}

export type SupportTicketStatus = 'unassigned' | 'in_progress' | 'replied' | 'email_failed_degraded'

export function parseTicketStatus(raw: string | string[] | undefined): SupportTicketStatus {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'in_progress' || value === 'replied' || value === 'email_failed_degraded') return value
  return 'unassigned'
}
