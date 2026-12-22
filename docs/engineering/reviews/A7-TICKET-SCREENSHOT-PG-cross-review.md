# 独立交叉评审报告：A7-TICKET-SCREENSHOT-PG

- **评审任务 ID**：`XR-A7-TICKET-SCREENSHOT-PG`
- **被审任务 ID**：`A7-TICKET-SCREENSHOT-PG`（Dot2：普通工单首条消息关联已验证截图）
- **实现作者**：`gemini`
- **评审作者**：`gemini-agy6`
- **评审基线提交**：`b87aede9a4`
- **评审结论**：`APPROVED`

## 1. 审阅范围与实跑门禁证据

- 已独立审阅主线合入提交 `b87aede9a4` 中 `A7-TICKET-SCREENSHOT-PG` 的全部业务实现、边界校验与新增 SHA-256 锁定验收测试清单。
- 云端 `agents-policy`、`accept-core`（含依赖审计、许可门禁、密钥扫描与 Semgrep 静态分析）及 3 路 `locked-tests` 分片全部通过并随 `deploy.yml` 全绿上线。

## 2. 六维必查项逐项核验

### 租户隔离
1019_a7_ticket_screenshot_staging.sql 强制启用 FORCE ROW LEVEL SECURITY 与 app_secure_tenant_table 租户隔离策略，校验与消费 SQL 均显式绑定 tenant_id = current_setting(app.current_tenant_id) 且 uploaded_by = userId，跨租户与同租户他人暂存截图一律拒绝且零信息泄露。

### 权限矩阵
严格维持 A7-02 权限边界：仅活跃租户下的活跃 OWNER/ADMIN/EDITOR/SALES/FINANCE 成员可提交 GENERAL/SITE 普通工单并关联本人已验真暂存截图；VIEWER、暂停成员/租户及特殊工单类别一律拦截；app_user 无 INSERT/DELETE 暂存行权限，仅可经服务端平台验真路径写入并在本人提交工单时受限标记消费。

### 幂等性
依托 pg_try_advisory_xact_lock 事务咨询锁与 external_ref 幂等键，同键同分类同主题同正文同截图集合重放返回 200 及原工单回执、不重复插单或重复消费；同键换图或增删截图严格返回 409 conflict 不覆盖原首条消息附件。

### 错误处理
校验前置且与 ticket、ticket_message、ticket_screenshot_staging 消费及 audit_log 处于同一数据库事务；任一截图不存在、未达 VERIFIED、已过期、已被消费或数据库异常均抛出规范 AppError 并整单回滚，无半成品工单残留。

### 敏感数据
禁止接收任意对象键、外链 URL 或客户端自报 MIME/大小元数据，附件落库元数据仅取自服务端魔数验真后的私有暂存记录；audit_log 保持最小化脱敏（仅记 category/priority/source/attachmentCount，不含主题、正文或对象路径）。

### 规格逐条对照
逐条核对 A7-02 与 A7-TICKET-SCREENSHOT-PG 验收标准：GENERAL/SITE 可选引用服务端已验真本人私有暂存截图、同事务原子落库、无图向后兼容、幂等与换图冲突保护、失败零半单及双端合成锁测均 100% 达标，结论 APPROVED。
