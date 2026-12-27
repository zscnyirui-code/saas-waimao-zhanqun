// 合规页和队列看到的“未办结个人数据请求”：台账里没结束的行，加上还没人接手、尚未进台账的工单。
export const OPEN_DSAR_SQL = `
  SELECT id, tenant_id, request_type, jurisdiction, status, received_at, due_at
    FROM data_subject_request
   WHERE status NOT IN ('COMPLETED', 'REJECTED')
  UNION ALL
  SELECT k.id, k.tenant_id,
         CASE coalesce(k.context->>'kind', k.context->>'action')
           WHEN 'erasure' THEN 'ERASURE' WHEN 'erase' THEN 'ERASURE' WHEN 'rectification' THEN 'RECTIFICATION'
           WHEN 'lookup' THEN 'ACCESS' ELSE 'PORTABILITY' END,
         NULL, 'RECEIVED', k.created_at, coalesce(k.resolution_due_at, k.created_at + interval '30 days')
    FROM ticket k
   WHERE k.category = 'DATA_SUBJECT_REQUEST' AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId']
     AND k.status NOT IN ('RESOLVED', 'CLOSED')
     AND NOT EXISTS (SELECT 1 FROM data_subject_request d WHERE d.tenant_id = k.tenant_id AND d.ticket_id = k.id)`
