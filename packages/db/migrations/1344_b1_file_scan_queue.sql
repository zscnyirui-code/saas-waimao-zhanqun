-- 1344_b1_file_scan_queue.sql · B1-03
-- 病毒扫描步骤（apps/admin/scripts/scan-uploads.ts）的排队时间：领一批 PENDING 时记下，一小时内不再领；
-- 没来得及扫的还原原值。扫描脚本用 worker 登录走 app_platform，不另加授权，也不建函数。
ALTER TABLE source_file ADD COLUMN scan_tried_at timestamptz;
ALTER TABLE source_file ADD COLUMN scan_tries smallint NOT NULL DEFAULT 0;

CREATE INDEX source_file_scan_queue ON source_file (scan_tried_at NULLS FIRST, created_at) WHERE scan_status = 'PENDING';

COMMENT ON COLUMN source_file.scan_tried_at IS 'B1-03 扫描步骤最近一次领走这个文件的时间；为空表示还没试过';
COMMENT ON COLUMN source_file.scan_tries IS 'B1-03 试过几次仍没有结论；达到 3 次，素材库显示“无法完成安全检查”（仍是 PENDING，照常每小时再试）';
COMMENT ON COLUMN source_file.scan_status IS 'B1-03 安全处理的结论：PENDING 还没处理完（含扫描步骤查不了的类型）；CLEAN 病毒扫描通过且内容与类型相符（工作簿另查无宏）。图片对外只用重编码去定位的副本；PDF 与工作簿内嵌的图片不重编码、PDF 里的脚本与附件不清除。REJECTED 被拒（带宏、伪装扩展名、病毒等），原因写在 scan_reason，不再解析';
