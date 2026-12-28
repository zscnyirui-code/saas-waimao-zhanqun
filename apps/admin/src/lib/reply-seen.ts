// A save names the reply it was made over, so that a change somebody else made meanwhile is told instead of overwritten.
// It goes in a request header. The mark only detects change (FNV-1a, 64 bit); it is no protection against anybody.

export const REPLY_SEEN_HEADER = 'x-reply-seen'
/** the newest reply to the buyer a screen knew of when it sends: its id, or 'none' */
export const LAST_REPLY_HEADER = 'x-reply-last'

/** the saved draft as a screen last saw it; null when there is none */
export type SeenReply = { readonly subject: string; readonly body: string } | null

export function replyMark(reply: { subject?: string | null; body?: string | null } | null | undefined): string {
  if (!reply) return 'none'
  let hash = 0xcbf29ce484222325n
  for (const char of JSON.stringify([(reply.subject ?? '').trim(), (reply.body ?? '').trim()])) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0) ?? 0)) * 0x100000001b3n)
  }
  return hash.toString(16)
}
