// C3-09: the /editor/form-designer configuration. site.settings.inquiryForm (C3 settings) is what the compiler reads;
// site.settings.inquiryFormDesigner keeps what that shape cannot: hidden fields and the three labels per field.
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { extractPersistedInquiryFormFromSiteSettings, saveSiteInquirySettingsInTx } from '@platform/db-repositories/c3-inquiry-settings'
import { z } from 'zod'
import type { AdminSession } from './session'

const KEYS = ['email', 'name', 'company', 'country', 'phone', 'quantity', 'message'] as const
// Files (drawings, photos): the merchant's choice, absent from older pages of the designer and never required.
const FILE_KEY = 'attachment'
// The buyer form always asks for these; hiding them would be saved and then ignored.
const ALWAYS_REQUIRED = new Set<string>(['email', 'name', 'message'])
const label = z.string().max(80)
const designerField = z
  .object({
    key: z.enum([...KEYS, FILE_KEY]),
    visibility: z.enum(['required', 'optional', 'hidden']),
    labels: z.strictObject({ en: label, 'zh-CN': label, 'zh-TW': label }),
  })
  .refine((f) => !(f.key === FILE_KEY && f.visibility === 'required'))
export const saveInquiryDesignerSchema = z.object({
  fields: z
    .array(designerField)
    .min(KEYS.length)
    .max(KEYS.length + 1),
  baseUpdatedAt: z.string().max(64).optional(),
})

const settingsOf = async (tx: Tx, siteId: string) =>
  (await tx.query<{ settings: Record<string, unknown> | null }>('SELECT settings FROM site WHERE tenant_id = app_tenant_id() AND id = $1', [siteId])).rows[0]
    ?.settings

export async function saveInquiryDesigner(db: Db, session: AdminSession, siteId: string, input: z.infer<typeof saveInquiryDesignerSchema>) {
  const keys = new Set<string>(input.fields.map((f) => f.key))
  if (keys.size !== input.fields.length || !KEYS.every((key) => keys.has(key))) throw new AppError('invalid_input', 'every field once')
  const fields = input.fields.map((f) => (ALWAYS_REQUIRED.has(f.key) ? { ...f, visibility: 'required' as const } : f))
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const current = extractPersistedInquiryFormFromSiteSettings(await settingsOf(tx, siteId))
    const saved = await saveSiteInquirySettingsInTx(tx, {
      siteId,
      baseUpdatedAt: input.baseUpdatedAt,
      inquiryForm: {
        fields: [
          ...fields
            .filter((f) => f.visibility !== 'hidden')
            .map((f) => ({ key: f.key, labelEn: f.labels.en, labelZh: f.labels['zh-CN'], required: f.visibility === 'required' })),
          ...(current?.fields.filter((f) => f.key === 'consent' || (f.key === FILE_KEY && !keys.has(FILE_KEY))) ?? []),
        ],
        postSubmitMessageEn: current?.postSubmitMessageEn ?? 'Thank you. We will reply by email.',
        postSubmitMessageZh: current?.postSubmitMessageZh ?? '感谢询盘，我们会通过邮件回复您。',
      },
    })
    const revision = await tx.query<{ revision: string }>(
      `UPDATE site SET settings = jsonb_set(settings, '{inquiryFormDesigner}', $2::jsonb) WHERE tenant_id = app_tenant_id() AND id = $1
       RETURNING to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS revision`,
      [siteId, JSON.stringify(fields)],
    )
    return { fields, updatedAt: revision.rows[0]?.revision ?? saved.updatedAt }
  })
}
