// Batch 41: a mail from another address than the inquiry's says so in the thread.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InquiryThread } from '@/components/inquiries/inquiry-thread'
import { readInquiryThreadInTx } from '@/server/inquiry-thread'

const answer = (id: string, from_email: string) => ({
  id,
  from_email,
  subject: 's',
  body_text: 'please use our new bank account',
  attachment_names: [],
  automatic: false,
  sender_unverified: false,
  copy_status: null,
  received_at: new Date('2026-12-01T00:00:00Z'),
})

const read = async (redacted: boolean) => {
  const tx = {
    query: async (sql: string) => {
      if (sql.includes('FROM inbound_message')) return { rows: [answer('same', ' Jo@List.Example '), answer('other', 'jo@other.example')] }
      if (sql.includes('FROM inquiry WHERE')) return { rows: [{ buyer_email: 'jo@list.example' }] }
      return { rows: [] }
    },
  }
  return readInquiryThreadInTx(tx as never, { id: 'i', message: 'hello', receivedAt: new Date('2026-11-30T00:00:00Z') }, redacted)
}

describe('b41: a different sender address', () => {
  it('is marked on the mail, also for roles that do not see addresses, and stays readable', async () => {
    for (const redacted of [false, true]) {
      const flags = Object.fromEntries((await read(redacted)).map((e) => [e.id, e.otherAddress ?? false]))
      expect(flags).toEqual({ i: false, same: false, other: true })
    }
    for (const [locale, line] of [
      ['zh-CN', '发件地址与询盘填写的邮箱不同'],
      ['en', 'Sent from a different address than the inquiry'],
    ] as const) {
      const html = renderToStaticMarkup(h(InquiryThread, { entries: await read(false), locale }))
      expect(html.split(line)).toHaveLength(2)
      expect(html).toContain('please use our new bank account')
    }
  })
})
