// A2-06: true for every row a member may count. With the workspace switch on, a SALES member keeps only inquiries assigned to them.
export const visibleInquirySql = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM membership vm JOIN tenant vt ON vt.id = vm.tenant_id
                WHERE vm.tenant_id = ${alias}.tenant_id AND vm.user_id = app_user_id() AND vm.role = 'SALES'
                  AND vt.sales_sees_own_inquiries_only AND ${alias}.assignee_id IS DISTINCT FROM vm.user_id)`

// D3-11: the buyer wrote by mail and nobody has replied since. The list mark, its filter and the home line share it.
export const newBuyerMessageSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM inbound_message m
            WHERE m.tenant_id = ${alias}.tenant_id AND m.inquiry_id = ${alias}.id AND NOT m.automatic
              AND m.received_at > coalesce((SELECT max(o.created_at) FROM outbound_message o
                                             WHERE o.tenant_id = m.tenant_id AND o.inquiry_id = m.inquiry_id AND o.kind = 'REPLY'),
                                           '-infinity'))`
