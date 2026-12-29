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

  it.each([
    ['en', 'cannot be downloaded here. Ask the buyer for another way to send them.'],
    ['zh-CN', '这里无法下载这些附件，请向买家索取其他发送方式。'],
  ])('says that a mail attachment cannot be fetched (%s)', (locale, words) => {
    const html = renderToStaticMarkup(
      h(InquiryThread, {
        entries: [{ id: 'm', kind: 'buyer', atIso: '2026-12-15T09:00:00.000Z', body: 'hi', attachmentNames: ['big.zip'] }] as never,
        locale,
      }),
    )
    expect(html).toContain(words)
  })

  it.each([
    ['en', 'Look in the copy in your mailbox'],
    ['zh-CN', '请查看转到你邮箱的副本'],
  ])('points to the copy in the mailbox when one was sent (%s)', (locale, words) => {
    const entry = { id: 'm', kind: 'buyer', atIso: '2026-12-15T09:00:00.000Z', body: 'hi', attachmentNames: ['spec.pdf'], copySent: true }
    expect(renderToStaticMarkup(h(InquiryThread, { entries: [entry] as never, locale }))).toContain(words)
  })
})
