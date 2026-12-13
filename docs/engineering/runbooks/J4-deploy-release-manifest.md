# J4 · 离线核对测试服后台候选构建

用于回答一个问题：**这份暂存材料与先前独立保存的清单逐项一致吗？** [核对工具](../../../infra/deploy/release-manifest.mjs) 只读材料，不查询 Git、连接数据库、执行 SQL 或部署。提交号由调用方声明（`source: "caller"`）。即使核对成功，也不能证明构建来源、可启动性、迁移已落库、服务健康或可回滚。

## 先准备可信材料

由获授权的操作者在受控的 Linux 环境确认构建来源和目标提交，准备**独占、静止、只读、已脱敏**的专用目录。不要直接指向工作树、原始 `.next`、线上槽位或正在写入的构建目录。构建元数据可能含预览密钥或内部配置，路径也可能泄露信息。先检查文件名和内容；指纹只代表脱敏后的副本。检查期间不可并发写入，工具不提供原子快照，也不会自动脱敏。

只放下列材料，固定层级不接受额外目录或文件：

```text
<stage>/
  pnpm-lock.yaml
  packages/db/migrations/       目标提交的全部 SQL
  apps/admin/.next/
    BUILD_ID
    build-manifest.json
    routes-manifest.json
    prerender-manifest.json
    required-server-files.json
    server/                    完整子树
    static/                    完整子树
```

- 锁文件和四份根清单均须非空。这里只算原始字节的 SHA-256，不校验依赖安装或清单业务语义。`BUILD_ID` 为 1 至 128 个 ASCII 字母、数字、下划线或连字符，末尾可有一个 LF；有无 LF 影响摘要。`server/` 和 `static/` 各须至少有一个非空 `.js` 文件。
- 迁移目录至少有一个文件，只接收四位编号、下划线、小写字母/数字/下划线、`.sql` 组成的非空 UTF-8 文件。工具复用 [正式迁移器](../../../packages/db/src/migrations.ts) 的命名、重复编号与事务控制检查。它不能发现首次制备时已漏掉的材料，须另与目标提交逐项核对。
- 使用没有符号链接、没有 `..` 路段的规范路径。文件须为单链接普通文件。构建子树拒绝隐藏项、反斜线、控制字符、`node_modules`、`pgdata`、`private`、`config` 等名称，也拒绝部分配置、凭据、备份、日志与数据库文件名。
- 两棵子树仅接收这些扩展名：`js mjs cjs json map wasm css rsc html body meta action png jpg jpeg webp avif gif svg ico woff woff2 ttf otf eot`。若遇未支持的合法产物，暂停核对并评估是否需要修订协议和测试，不可删改文件来凑通过。
- 暂存树最多 10,000 个条目，文件合计最多 512 MiB；单文件最多 32 MiB，其中单个 SQL 最多 1 MiB，所有 SQL 合计最多 16 MiB。构建子树路径相对 `.next/` 最多 32 层、512 字节。清单最多 8 MiB。

## 生成与复核

从可信的工具仓库根目录运行，使用项目约定的 Node 和锁定依赖。`STAGE` 为上述专用目录，`COMMIT` 为独立确认的 40 位小写十六进制提交号（不能全零），`RECORDS` 为树外可信的受限目录。只在首次接收时生成，以下示例由 shell 新建文件，工具本身不写清单文件：

```sh
set -eu
umask 077
: "${STAGE:?}" "${COMMIT:?}" "${RECORDS:?}"
first="$(mktemp "$RECORDS/j4-manifest.XXXXXXXX")"
TSX_DISABLE_CACHE=1 node --import tsx infra/deploy/release-manifest.mjs create "$STAGE" "$COMMIT" > "$first"
TSX_DISABLE_CACHE=1 node --import tsx infra/deploy/release-manifest.mjs verify "$STAGE" "$COMMIT" "$first"
```

只有两步都成功，才将 `$first` 独立保管为首份清单，限制写入并保护完整性。生成失败时，重定向仍可能留下空文件或残缺文件，不能作证据。清单是单行 JSON 加一个 LF，含声明的提交号、锁文件摘要、构建编号、相对路径、迁移名和各文件摘要。构建文件按相对 `.next/` 的 POSIX 路径排序，迁移按文件名排序。清单中的文件名和构建编号是明文，不要贴入公开日志。

再次复核时，使用独立保管并验证来源的首份清单 `TRUSTED_MANIFEST`，保持其原始字节，以独立确认的预期提交号执行：

```sh
TSX_DISABLE_CACHE=1 node --import tsx infra/deploy/release-manifest.mjs verify "$STAGE" "$COMMIT" "$TRUSTED_MANIFEST"
```

| 退出码 | 结论与动作 |
|---|---|
| 0 | `create` 成功生成清单；`verify` 重新计算后完全一致，标准输出为空。清单不含依赖安装目录、完整运行环境、权限或空目录。 |
| 1 | `verify` 字节比对不符，包括不同提交号、内容变化、截断、改排版或换行。隔离候选，复查来源；不可现场重建基准覆盖差异。 |
| 2 | 工具无法核验，例如参数、文件类型、目录结构、迁移规则或大小不符合要求。停止并排查；不能将失败当作一致。 |

仅在命令正常执行完毕时解释上述退出码；加载依赖失败、进程中断或结果不明都应停止。此清单不是备份，也不能单凭 `.deployed-commit` 还原旧文件。另按[保留库迁移历史预检](J4-migration-upgrade-preflight.md)核对实际历史。服务栈重启可能自动执行迁移；即便前滚预检通过，也不授权切回旧应用。缺少可信旧产物、历史不一致、有待应用迁移或未验证恢复方案时，不得自动回滚。实际部署另查[部署回执](../../../infra/deploy/README.md)。
