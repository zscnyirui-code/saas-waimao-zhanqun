// A2-06: true for every row a member may count. With the workspace switch on, a SALES member keeps only inquiries assigned to them.
export const visibleInquirySql = (alias: string): string =>
  `NOT EXISTS (SELECT 1 FROM membership vm JOIN tenant vt ON vt.id = vm.tenant_id
                WHERE vm.tenant_id = ${alias}.tenant_id AND vm.user_id = app_user_id() AND vm.role = 'SALES'
                  AND vt.sales_sees_own_inquiries_only AND ${alias}.assignee_id IS DISTINCT FROM vm.user_id)`
