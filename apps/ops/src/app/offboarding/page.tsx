import { OpsStatementPage } from '@/components/ops-not-configured'

export const dynamic = 'force-dynamic'

export default function OffboardingPage() {
  return (
    <OpsStatementPage
      slug="offboarding"
      statement={{
        en: 'Tenant offboarding and permanent deletion are not part of this launch. No offboarding job can be started or tracked here.',
        zh: '本次上线不包含租户下线与永久删除。这里不能发起或跟踪下线任务。',
      }}
    />
  )
}
