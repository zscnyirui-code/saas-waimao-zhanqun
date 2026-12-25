import { OpsStatementPage } from '@/components/ops-not-configured'

export const dynamic = 'force-dynamic'

export default function NoticesPage() {
  return (
    <OpsStatementPage
      slug="notices"
      statement={{
        en: 'Publishing platform announcements to merchants is not configured. Nothing can be composed or sent here.',
        zh: '向商户发布平台公告的功能尚未配置。这里不能撰写或发送公告。',
      }}
    />
  )
}
