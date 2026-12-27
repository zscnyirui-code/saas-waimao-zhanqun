'use client'

import { useState } from 'react'
import { ContactPrivacyDialog } from './directory/contact-privacy-dialog'
import { type NormalizedDirectoryContact, type PrivacyActionKind, toShortCrmRef } from './directory/contacts-directory-model'
import en from './directory/messages.en.json'
import zhCN from './directory/messages.zh-CN.json'

// The export here ends with a file, so the dialog's "nothing is downloaded" wording is replaced for that action.
const forbiddenCopy = { en: 'Your role cannot file this privacy request.', zh: '当前角色无权提交这项隐私申请。' }

const exportCopy = {
  en: {
    exportTitle: 'Export customer data',
    exportDescription: 'Verify with your authenticator. The export is recorded and this customer’s record downloads as a JSON file.',
    confirmExportScope: 'The file holds the saved contact record shown here. The request is recorded against this customer.',
    submitExport: 'Verify & download',
    receiptHeading: 'File downloaded and request recorded',
    receiptNote: 'The downloaded file holds the saved contact record. Nothing was erased.',
  },
  zh: {
    exportTitle: '导出客户资料',
    exportDescription: '用验证器核实身份后，本次导出会留下记录，并下载这位客户的 JSON 文件。',
    confirmExportScope: '文件内容是此处显示的已保存联系人资料；本次申请记在这位客户名下。',
    submitExport: '核实并下载',
    receiptHeading: '文件已下载，申请已记录',
    receiptNote: '下载的文件是已保存的联系人资料。没有删除任何数据。',
  },
}

interface Props {
  locale: string
  tenantId: string
  action: PrivacyActionKind | null
  customer: { id: string; company: string; contact: string; email?: string } | null
  buildFile: () => unknown
  onClose: () => void
}

/** The customer drawer's export and erasure, through the recorded, authenticator-verified contact privacy request. */
export function DrawerPrivacy({ locale, tenantId, action, customer, buildFile, onClose }: Props) {
  const [forbidden, setForbidden] = useState<string | null>(null)
  const lang = locale === 'en' ? 'en' : 'zh'
  if (!customer) return null
  if (!action)
    return forbidden === customer.id ? (
      <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
        {forbiddenCopy[lang]}
      </p>
    ) : null
  const copy = (locale === 'en' ? en : zhCN).privacyDialog
  const contact: NormalizedDirectoryContact = {
    id: customer.id,
    shortRef: toShortCrmRef(customer.id, 'CUS'),
    company: customer.company,
    contactName: customer.contact,
    email: customer.email ?? '—',
    phone: '',
    country: '—',
    source: '—',
    ownerId: null,
    ownerShortRef: null,
    ownerName: '—',
    handoffFrom: null,
    handoffFromShortRef: null,
    handoffFromName: null,
    nextFollowUpOn: null,
    stage: 'qualified',
    updatedAtIso: null,
    erasurePending: false,
    category: '',
    level: '',
    tags: [],
  }

  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(buildFile(), null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `customer-${contact.shortRef}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <ContactPrivacyDialog
      open
      activeTenantId={tenantId}
      action={action}
      contact={contact}
      copy={action === 'export' ? { ...copy, ...exportCopy[lang] } : copy}
      onClose={onClose}
      onForbidden={() => setForbidden(customer.id)}
      onSuccess={() => {
        if (action === 'export') download()
      }}
    />
  )
}
