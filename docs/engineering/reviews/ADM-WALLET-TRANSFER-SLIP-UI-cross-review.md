# 独立交叉评审报告：ADM-WALLET-TRANSFER-SLIP-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-WALLET-TRANSFER-SLIP-UI`（模块 `A5` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1416 / `b007b813b5d152049ea4108960e210e952ae45f6`（`2026-12-18T13:32:05Z`，分支 `agent/agy2-adm-wallet-transfer-slip-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/wallet/transfer-slip/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫入口，并通过 `buildWalletTransferAccountSummary` 生成脱敏的 `workspaceShortRef`、`accountShortRef` 与确定性 `scopeKey`，零原始 36 位 UUID 透传至客户端。

## 2. 权限矩阵

- `transfer-slip-model.ts` 强制限定凭证提交角色白名单 `TRANSFER_SLIP_SUBMITTER_ROLES = ['owner', 'finance']`（`canSubmitTransferSlip`），非授权角色或服务端返回 403 时禁用写入口。
- 凭证文件严格校验大小上限（`10 MB`）与 MIME/扩展名白名单（`application/pdf`、`image/png`、`image/jpeg`）。

## 3. 幂等性

- 完整支持对公转账凭证三态回执：`pending`（待核对期间可用余额不变）、`duplicate`（同一凭证号重复提交不重复入账并关联原凭证记录）与 `matched`（已核对入账及脱敏入账流水号）。
- 金额运算与版本化价目表（支持 2 位与 4 位小数精度）全程采用无损 `BigInt` 最小货币单位，杜绝浮点误差；提交飞行中具备防连点禁用锁。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 安全边界；清晰区分 `unconnected`（`NOT_CONNECTED` / `HTTP_404` / `HTTP_501` / `HTTP_503`）、`forbidden` 与 `error` 态，提交失败时保留抽屉与草稿支持直接重试。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- 采用去除易混字符（`0`/`O`/`1`/`I`）的 32 字符财务短码字母表（`SAFE_SHORT_ALPHABET`）对所有 36 位 UUID 进行全量脱敏；密钥扫描 0 处告警。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/wallet/transfer-slip/{page.tsx,loading.tsx,error.tsx,transfer-slip-model.ts,transfer-slip-workbench.tsx,transfer-slip-drawer-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 3 个 `min-h-11` 导航链接（`/wallet`、`/wallet/billing`、`/wallet/transfer`）；中英文 `messages.*.json` 键值 **117/117 完全对称**。
- 锁测清单 `.eng/test-locks/adm-wallet-transfer-slip-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
