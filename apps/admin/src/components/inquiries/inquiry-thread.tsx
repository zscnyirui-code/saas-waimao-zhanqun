'use client'

// 询盘往来记录（手机详情页与桌面收件箱共用）：按时间顺序，纯文本。
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'

const COPY = {
  en: {
    buyer: 'Buyer',
    reply: 'Reply',
    receipt: 'Automatic confirmation',
    hidden: 'Message text is hidden for your role.',
    sandbox: 'Stored on the platform only. External mail is not connected, so it has not reached the buyer.',
    automatic: 'Automatic answer',
    unverified: 'The sender could not be verified.',
    attachments: 'Attachments (not stored):',
    files: 'Files from the buyer (virus-scanned on download):',
    copyNotSent: 'No copy has reached your mailbox.',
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
    reply: '回复',
    receipt: '自动确认信',
    hidden: '当前角色看不到正文。',
    sandbox: '只保存在平台内。外部邮件尚未接通，买家没有收到。',
    automatic: '自动回复',
    unverified: '无法核实发件人。',
    attachments: '附件（未保存）：',
    files: '买家上传的文件（下载时做病毒扫描）：',
    copyNotSent: '转给你邮箱的副本还没有送达。',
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

export function InquiryThread({ entries, locale }: { entries: readonly InquiryThreadEntry[]; locale: string }) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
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
              {t[entry.kind]}
              {entry.author ? ` · ${entry.author}` : ''}
              {entry.automatic ? ` · ${t.automatic}` : ''}
              {entry.status ? ` · ${t.status[entry.status as keyof typeof t.status] ?? entry.status}` : ''}
            </span>
            <time dateTime={entry.atIso}>{time(entry.atIso)} UTC</time>
          </div>
          {entry.fromEmail || entry.toEmail ? <p className="mt-1 break-all text-xs text-ink-muted">{entry.fromEmail ?? entry.toEmail}</p> : null}
          {entry.senderUnverified ? <p className="mt-1.5 text-xs text-danger">{t.unverified}</p> : null}
          {entry.subject ? <p className="mt-1 break-words text-sm font-medium text-ink">{entry.subject}</p> : null}
          {entry.body === null ? (
            <p className="mt-2 text-sm text-ink-muted">{t.hidden}</p>
          ) : (
            <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink">{entry.body}</p>
          )}
          {entry.attachmentNames?.length ? (
            <p className="mt-1.5 break-words text-xs text-ink-muted">
              {t.attachments} {entry.attachmentNames.join(', ')}
            </p>
          ) : null}
          {entry.attachments?.length ? (
            <div className="mt-2 text-xs text-ink-muted">
              <p>{t.files}</p>
              <ul className="mt-1 space-y-1">
                {entry.attachments.map((file) => (
                  <li key={file.id}>
                    {/* the buyer's first message carries the inquiry's own id */}
                    <a className="break-all text-sm text-ink underline" href={`/api/merchant/inquiries/${entry.id}/attachments/${file.id}`}>
                      {file.fileName}
                    </a>{' '}
                    ({Math.max(1, Math.round(file.sizeBytes / 1024))} KB)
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
