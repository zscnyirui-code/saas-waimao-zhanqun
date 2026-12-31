/** The reason a reply to an erased buyer is refused with. */
export const BUYER_ERASED = 'buyer_erased'

/**
 * What erasing a buyer leaves on an inquiry that has to be kept (apps/ops dsar-buyer-data.ts): no buyer at all and a
 * blanked message. There is no column for it, so the empty buyer fields tell it from a message that only says "[erased]".
 */
export function isErasedBuyer(row: {
  readonly message: string
  readonly buyer_name?: string | null
  readonly buyer_company?: string | null
  readonly buyer_email?: string | null
  readonly buyer_phone?: string | null
  readonly shipping_address?: string | null
}): boolean {
  return row.message === '[erased]' && !row.buyer_name && !row.buyer_company && !row.buyer_email && !row.buyer_phone && !row.shipping_address
}
