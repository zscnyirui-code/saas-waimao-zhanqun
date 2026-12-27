// One short reference per support ticket, the same on every screen: TKT- and the last six characters of its id.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function ticketReference(ticketId: string): string {
  return `TKT-${ticketId.replaceAll('-', '').slice(-6).toUpperCase()}`
}

export interface TicketReferenceQuery {
  /** Lower-case hex as typed after TKT- */
  readonly hex: string
  /** Staff screens used to show the first eight characters of the id */
  readonly firstEight: string | null
}

/**
 * Reads a typed reference, including the forms shown before: TKT-4DC0DE, TKT-01-4DC0DE, TKT-8e055506.
 * A full id or other text returns null.
 */
export function parseTicketReference(input: string): TicketReferenceQuery | null {
  const text = input.trim()
  if (UUID_RE.test(text)) return null
  const hex = (/^(?:Ref\s+)?TKT-(?:\d{1,4}-)?([0-9a-f]{6,12})$/i.exec(text) ?? /^([0-9a-f]{8})$/i.exec(text))?.[1]?.toLowerCase()
  return hex ? { hex, firstEight: hex.length === 8 ? hex : null } : null
}
