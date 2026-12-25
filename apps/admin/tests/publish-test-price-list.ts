// What operations staff do on /wallet-metering before usage can be charged: publish a price list (test figures).
import type { TestDb } from '@platform/db/testing'

export async function publishTestPriceList(tdb: TestDb): Promise<void> {
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (sql: string, params: unknown[] = []) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
    const staff = await id("INSERT INTO user_account (email, display_name) VALUES ('tariff@staff.test', 'tariff')")
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff])
    const endpoint = await id(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ('platform-text-v1', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
    )
    const list = await id("INSERT INTO price_list (version, effective_from, change_note) VALUES (1, now(), 'test list')")
    await tx.query(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1, 3000, 'MODEL', 'platform-text-v1', 'TOKEN', $2, 'neutral', 'neutral-text', 'SG',
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await tx.query(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 100000, 130000),
              ($1, 3000, 'THIRD_PARTY', 'kyb_check', 'COUNT', 'KYB_CHECK', 500000, 650000),
              ($1, 3000, 'THIRD_PARTY', 'sms_alert', 'COUNT', 'SMS', 50000, 65000)`,
      [list],
    )
    await tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [list, staff])
  })
}
