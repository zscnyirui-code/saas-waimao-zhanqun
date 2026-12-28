// The buyer link of a quote is shown once and only its hash is stored. "Reply with this link" hands it to the reply box of
// the same tab through sessionStorage: never through the address or a server.

const key = (quoteId: string) => `quote-link:${quoteId}`

export function stashQuoteLink(quoteId: string, url: string): void {
  try {
    sessionStorage.setItem(key(quoteId), url)
  } catch {
    // storage refused: the reply box then says the link has to be copied
  }
}

/**
 * Takes the handed-over link once. Only the buyer quote page whose token has this SHA-256 (the hash stored on the quote) is
 * accepted, over https or a local development host; anything else is dropped.
 */
export async function takeQuoteLink(quoteId: string, tokenSha256: string | null): Promise<string | null> {
  try {
    const stored = sessionStorage.getItem(key(quoteId))
    sessionStorage.removeItem(key(quoteId))
    if (!stored || !tokenSha256) return null
    const url = new URL(stored)
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    const token = url.searchParams.get('token')
    if ((url.protocol !== 'https:' && !local) || url.username || url.password || !/^(\/[A-Za-z-]+)?\/quote$/.test(url.pathname) || !token) return null
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    return hex === tokenSha256 ? url.href : null
  } catch {
    return null
  }
}
