// Says on the merchant's own screens that a fact stays with them (lib/fact-evidence-rule).
import { isInternalCostKey } from '@/lib/fact-evidence-rule'

export function InternalFactLabel({ attributeKey, name, locale }: { attributeKey: string; name?: string | undefined; locale: string }) {
  if (!isInternalCostKey(attributeKey) && !(name && isInternalCostKey(name))) return null
  return (
    <span data-internal-fact="" className="mt-0.5 block text-xs font-medium text-warn">
      {locale === 'en' ? 'Internal, not shown to buyers' : '内部信息，不对买家显示'}
    </span>
  )
}
