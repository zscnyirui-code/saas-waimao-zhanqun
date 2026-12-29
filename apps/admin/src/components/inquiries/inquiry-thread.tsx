'use client'

// 询盘往来记录（手机详情页与桌面收件箱共用）：按时间顺序，纯文本。
import { useState } from 'react'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'

const COPY = {
  en: {
    buyer: 'Buyer',
    incoming: 'Incoming email',
    teamAddress: 'This mail names an address of your team as its sender. That can be forged. Check with your colleague before acting on it.',
    unknownSender: 'Unknown sender: the mail holds no single readable sender address. Do not act on it without checking.',
    reply: 'Reply',
    receipt: 'Automatic confirmation',
    hidden: 'Message text is hidden for your role.',
    sandbox: 'Stored on the platform only. External mail is not connected, so it has not reached the buyer.',
    automatic: 'Automatic answer',
    unverified: 'The sender could not be verified.',
    otherAddress: 'Sent from a different address than the inquiry. Check that it really is the buyer before acting on it.',
    attachments: 'Attachments (not stored):',
    attachmentsInCopy:
      'These files cannot be downloaded here. Look in the copy in your mailbox: files up to 28 MB in total are attached to it. If they are missing there, ask the buyer to send them another way.',
    attachmentsTooLarge: 'These files were too large and were not sent with the copy to your mailbox. Ask the buyer for another way to send them.',
    attachmentsAsk: 'These files cannot be downloaded here. Ask the buyer for another way to send them.',
    files: 'Files from the buyer (virus-scanned on download):',
    copyNotSent: 'No copy has reached your mailbox.',
    refused: {
      scanner: 'Not downloaded: the virus scanner is not answering. Try again later.',
      infected: 'Not downloaded: the file did not pass the virus check. Ask the buyer for another way to send it.',
      uncheckable: 'Not downloaded: the file is password-protected or too large to virus-check. Ask the buyer for an unprotected copy.',
      other: 'This file cannot be downloaded. Reload the page and try again.',
    },
    status: {
      QUEUED: 'Waiting to be sent',
      SENT: 'Sent',
      DELIVERED: 'Delivered',
      BOUNCED: 'Bounced',
      COMPLAINED: 'Reported as spam',
      FAILED: 'Not sent',
      SUPPRESSED: 'Not sent: address is blocked',
    },
  },
  'zh-CN': {
    buyer: '买家',
    incoming: '收到的邮件',
    teamAddress: '这封邮件把你团队成员的邮箱写成了发件人，这可能是伪造的。按信中内容操作前请先向该同事核实。',
    unknownSender: '发件人未知：这封邮件里无法读出唯一的发件地址。核实之前请勿按信中内容操作。',
    reply: '回复',
    receipt: '自动确认信',
    hidden: '当前角色看不到正文。',
    sandbox: '只保存在平台内。外部邮件尚未接通，买家没有收到。',
    automatic: '自动回复',
    unverified: '无法核实发件人。',
    otherAddress: '发件地址与询盘填写的邮箱不同，按信中要求操作前请先核实是否为买家本人。',
    attachments: '附件（未保存）：',
    attachmentsInCopy: '这里无法下载这些附件。请查看转到你邮箱的副本：总计不超过 28 MB 的附件会随副本送达。如果副本里没有，请向买家索取其他发送方式。',
    attachmentsTooLarge: '这些附件过大，没有随副本发送到你的邮箱。请向买家索取其他发送方式。',
    attachmentsAsk: '这里无法下载这些附件，请向买家索取其他发送方式。',
    files: '买家上传的文件（下载时做病毒扫描）：',
    copyNotSent: '转给你邮箱的副本还没有送达。',
    refused: {
      scanner: '未下载：病毒扫描暂时没有响应，请稍后再试。',
      infected: '未下载：该文件没有通过病毒检查。请向买家索取其他发送方式。',
      uncheckable: '未下载：文件有密码保护或过大，无法做病毒扫描。请向买家索取不加密的文件。',
      other: '无法下载该文件，请刷新页面后重试。',
    },
    status: {
      QUEUED: '等待发送',
      SENT: '已发送',
      DELIVERED: '已送达',
      BOUNCED: '被退信',
      COMPLAINED: '被投诉为垃圾邮件',
      FAILED: '发送失败',
      SUPPRESSED: '未发送：地址已被屏蔽',
    },
  },
} as const

const time = (iso: string) => iso.slice(0, 16).replace('T', ' ')

type Refusal = keyof (typeof COPY)['en']['refused']

/** Downloads the file, or says why not: following the link would leave the page for the route's JSON. */
async function download(href: string, fileName: string): Promise<Refusal | null> {
  try {
    const res = await fetch(href, { mode: 'same-origin', cache: 'no-store' })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: string; reason?: string } | null
      if (body?.reason === 'infected') return 'infected'
      if (body?.reason === 'file_cannot_be_checked') return 'uncheckable'
      return body?.code === 'external_unavailable' ? 'scanner' : 'other'
    }
    const url = URL.createObjectURL(await res.blob())
    const link = Object.assign(document.createElement('a'), { href: url, download: fileName })
    link.click()
    // the download starts after the click returns
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return null
  } catch {
    return 'other'
  }
}

export function InquiryThread({ entries, locale }: { entries: readonly InquiryThreadEntry[]; locale: string }) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [refused, setRefused] = useState<{ id: string; why: Refusal } | null>(null)
  return (
    <ol data-inquiry-thread="" className="space-y-3">
      {entries.map((entry) => (
        <li
          key={`${entry.kind}-${entry.id}`}
          data-thread-entry={entry.kind}
          className={`min-w-0 rounded-[var(--radius-control)] border border-line p-3.5 ${entry.kind === 'buyer' ? 'bg-canvas' : 'bg-surface-muted'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span className="font-medium text-ink">
              {entry.teamAddress || entry.unknownSender ? t.incoming : t[entry.kind]}
              {entry.author ? ` · ${entry.author}` : ''}
              {entry.automatic ? ` · ${t.automatic}` : ''}
              {entry.status ? ` · ${t.status[entry.status as keyof typeof t.status] ?? entry.status}` : ''}
            </span>
            <time dateTime={entry.atIso}>{time(entry.atIso)} UTC</time>
          </div>
          {!entry.unknownSender && (entry.fromEmail || entry.toEmail) ? (
            <p className="mt-1 break-all text-xs text-ink-muted">{entry.fromEmail ?? entry.toEmail}</p>
          ) : null}
          {entry.otherAddress ? (
            <p data-other-address="" className="mt-1.5 text-xs font-medium text-danger">
              {t.otherAddress}
            </p>
          ) : null}
          {entry.teamAddress ? <p className="mt-1.5 text-xs font-medium text-ink">{t.teamAddress}</p> : null}
          {entry.unknownSender ? <p className="mt-1.5 text-xs font-medium text-danger">{t.unknownSender}</p> : null}
          {entry.senderUnverified ? <p className="mt-1.5 text-xs text-danger">{t.unverified}</p> : null}
          {entry.subject ? <p className="mt-1 break-words text-sm font-medium text-ink">{entry.subject}</p> : null}
          {entry.body === null ? (
            <p className="mt-2 text-sm text-ink-muted">{t.hidden}</p>
          ) : (
            <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink">{entry.body}</p>
          )}
          {entry.attachmentNames?.length ? (
            <div className="mt-1.5 break-words text-xs text-ink-muted">
              <p>
                {t.attachments} {entry.attachmentNames.join(', ')}
              </p>
              <p>{entry.copyWithoutFiles ? t.attachmentsTooLarge : entry.copySent ? t.attachmentsInCopy : t.attachmentsAsk}</p>
            </div>
          ) : null}
          {entry.attachments?.length ? (
            <div className="mt-2 text-xs text-ink-muted">
              <p>{t.files}</p>
              <ul className="mt-1 space-y-1">
                {entry.attachments.map((file) => (
                  <li key={file.id}>
                    {/* the buyer's first message carries the inquiry's own id */}
                    <a
                      className="break-all text-sm text-ink underline"
                      href={`/api/merchant/inquiries/${entry.id}/attachments/${file.id}`}
                      onClick={(event) => {
                        event.preventDefault()
                        setRefused(null)
                        void download(event.currentTarget.href, file.fileName).then((why) => why && setRefused({ id: file.id, why }))
                      }}
                    >
                      {file.fileName}
                    </a>{' '}
                    ({Math.max(1, Math.round(file.sizeBytes / 1024))} KB)
                    {refused?.id === file.id ? (
                      <p role="alert" className="mt-0.5 text-danger">
                        {t.refused[refused.why]}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {entry.copySent === false ? <p className="mt-1.5 text-xs text-ink-muted">{t.copyNotSent}</p> : null}
          {entry.deliveryEnvironment === 'SANDBOX_QUEUE' ? <p className="mt-1.5 text-xs text-ink-muted">{t.sandbox}</p> : null}
        </li>
      ))}
    </ol>
  )
}
