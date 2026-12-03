// 详细筛选（D2-01）：负责人、国家、质量、关键词。放在 <search> 里，GET 提交（mwg: forms）；默认收起，手机上不占地方。
import { SlidersHorizontal } from 'lucide-react'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/field'
import { type InquiryFilter, QUALITY_TIERS } from '@/server/inquiries'

export async function FilterBar({ filter, members }: { filter: InquiryFilter; members: { userId: string; displayName: string }[] }) {
  const t = await getTranslations('inquiries')
  const active = Boolean(filter.assignee || filter.country || filter.quality || filter.q)
  return (
    <details open={active} className="group mt-3 rounded-[var(--radius-card)] border border-line bg-surface">
      <summary className="ui-interactive flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-[var(--radius-card)] px-4 text-sm text-ink-muted [&::-webkit-details-marker]:hidden">
        <SlidersHorizontal aria-hidden="true" size={16} />
        {t('filters')}
      </summary>
      <search className="border-t border-line p-4">
        <form method="get" action="/inquiries" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] lg:items-end">
          {filter.status ? <input type="hidden" name="status" value={filter.status} /> : null}
          <div>
            <Label htmlFor="f-q">{t('filterQuery')}</Label>
            <Input
              id="f-q"
              name="q"
              type="search"
              defaultValue={filter.q ?? ''}
              maxLength={100}
              placeholder={t('filterQueryHint')}
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
          <div>
            <Label htmlFor="f-assignee">{t('filterAssignee')}</Label>
            <Select id="f-assignee" name="assignee" defaultValue={filter.assignee ?? ''}>
              <option value="">{t('anyOption')}</option>
              <option value="me">{t('mine')}</option>
              <option value="unassigned">{t('unassigned')}</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="f-country">{t('filterCountry')}</Label>
            <Input
              id="f-country"
              name="country"
              defaultValue={filter.country ?? ''}
              maxLength={2}
              pattern="[A-Za-z]{2}"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div>
            <Label htmlFor="f-quality">{t('filterQuality')}</Label>
            <Select id="f-quality" name="quality" defaultValue={filter.quality ?? ''}>
              <option value="">{t('anyOption')}</option>
              {QUALITY_TIERS.map((q) => (
                <option key={q} value={q}>
                  {t(`quality.${q}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex gap-2">
            <Button type="submit">{t('applyFilters')}</Button>
            {active ? (
              <Button asChild variant="ghost">
                <Link href={filter.status ? `/inquiries?status=${filter.status}` : '/inquiries'}>{t('clearFilters')}</Link>
              </Button>
            ) : null}
          </div>
        </form>
      </search>
    </details>
  )
}
