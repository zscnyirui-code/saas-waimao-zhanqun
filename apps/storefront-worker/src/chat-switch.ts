// The merchant's chat switch on pages that are already published: once it is off, every page is served with the chat hidden,
// so a buyer never writes into a window nobody reads. The published files stay as they are, and on brings the chat back.
import type { ChatwootTokenDb } from './chatwoot-widget.ts'

// the window with its button, and a section the merchant placed to open it
const CHAT_PARTS = ['data-buyer-chat-widget', 'block-chat-launcher']
const HIDE_CHAT = '<style>[data-buyer-chat-widget],.block-chat-launcher{display:none!important}</style>'

export const hasBuiltinChat = (html: string) => CHAT_PARTS.some((part) => html.includes(part))

export function hideBuiltinChat(html: string): string {
  const end = html.lastIndexOf('</body>')
  return end < 0 ? html + HIDE_CHAT : html.slice(0, end) + HIDE_CHAT + html.slice(end)
}

/** Whether this tenant has switched its web chat off (migration 1453). Throws when the database cannot say. */
export async function isChatSwitchedOff(db: ChatwootTokenDb, tenantId: string): Promise<boolean> {
  return db.asPublic({ tenantId }, async (tx) => {
    const res = await tx.query<{ off: boolean | null }>('SELECT d5_web_chat_switched_off() AS off')
    return res.rows[0]?.off === true
  })
}
