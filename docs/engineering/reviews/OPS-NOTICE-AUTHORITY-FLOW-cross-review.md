# 独立交叉评审报告：OPS-NOTICE-AUTHORITY-FLOW

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `OPS-NOTICE-AUTHORITY-FLOW`（模块 `I2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1412 / `a852323afa7f1d5d7e40f4aa1c8baec984cd021f`（`2026-12-18T13:27:31Z`，分支 `agent/agy2-ops-notice-authority-flow`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/ops/src/app/notice-authority/page.tsx` 通过 `requireNoticeAuthorityOpsSession('/notice-authority')` 强制运营 2FA 会话守卫（未登录重定向 `/login?next=%2Fnotice-authority`）。
- `notice-authority-model.ts` 对反通知实施强制原单关联硬守卫（缺失返回 `original_notice_required`，不存在或跨租户返回 `original_notice_not_found`），并显式禁止 `CROSS_TENANT_BULK` 跨租户批量披露范围。

## 2. 权限矩阵

- 写操作角色白名单严格限定为 `OPS_RISK` / `OPS_LEGAL` / `OPS_ADMIN` / `SUPER_ADMIN` / `OPS_SUPER_ADMIN`，非授权角色返回 `forbidden_role`。
- 监管来函高危披露强制要求双人异体复核（`dual_review_required` / `dual_review_self_forbidden`），数据范围严格限定在 `PERMITTED_AUTHORITY_DATA_SCOPES`（禁止 `CREDENTIAL_MATERIAL` 与 `CROSS_TENANT_BULK`）。

## 3. 幂等性

- 侵权通知严格沿四阶段状态机流转（`pending_evidence` → `takedown_applied` → `counter_notice_received` → `decision_recorded`），监管来函已披露后再次提交返回 `already_disclosed` 阻断重复披露。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 边界，覆盖 `loading` / `empty` / `error` / `not_connected` / `forbidden` 五类显式视图态；静态扫描危险 DOM 调用与硬编码色值命中数为 `0`。

## 5. 敏感数据

- 受限保密披露（`confidential: true`）对商户可见审计视图（`MerchantVisibleAuditEntry`）执行严格屏蔽；36 位原始 UUID 经去易混字符表哈希脱敏；密钥扫描 0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/ops/src/app/notice-authority/{page.tsx,loading.tsx,error.tsx,ops-route-session.ts,notice-authority-model.ts,notice-authority-workbench.tsx,notice-authority-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **159/159 完全对称**；锁测清单 `.eng/test-locks/ops-notice-authority-flow-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`apps/ops` `tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
