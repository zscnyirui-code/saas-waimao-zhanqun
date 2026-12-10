# ENG-18：单任务领取云端入口（显式调用，未切换）

本改动提供 #173 的单记录存储、私有 HTTPS 协调器和 CLI 入口。它不改
`eng task claim`、`eng next`、`agents-policy` 或现有自动分派；
不会连接、迁移或覆盖旧台账。不要将该入口用于已有旧写端同时处理的任务。

## 私有云端部署

在所有工位都能通过私有网络访问的一台云主机上运行
`node tools/eng/claims-v2-server.mjs`。SQLite 必须保存在这台主机的
持久私有磁盘，不要复制数据库到各工位，也不要用网络共享文件系统。
`ENG_CLAIM_DB` 是数据库绝对路径，所在目录须为 0700。通过
`ENG_CLAIM_KEY`、`ENG_CLAIM_CERT` 提供服务端 TLS 文件。
默认仅监听 127.0.0.1:9443；如需跨工位访问，明确设置
`ENG_CLAIM_HOST` 为云主机的私网地址，并限制防火墙来源。
客户端必须验证证书，不接受 HTTP、重定向或禁用证书验证。

`ENG_CLAIM_GRANTS` 指向 0600 的 JSON 文件，包含授权项数组。每项为
`{digest, repositoryId, branch, subject, access}`：digest 是随机 32 字节的
base64url 令牌字符串的 SHA-256 小写十六进制摘要；repositoryId 是 GitHub
仓库数字 ID 的字符串；branch、subject 由维护者核验；access 为 read 或 write。
一组已核验的工位身份单独授权，不能用同一凭据冒充另一分支；只读身份只能查询
可用性。授权表、令牌与服务私钥只通过云端密钥管理分发，不入 Git。
服务只根据授权表确定仓库、工作分支和主体，不接受请求自报。

## 调用和验收

为调用方设置 `ENG_CLAIM_URL`（私有 HTTPS 服务的 `/v1/claim`）和其
`ENG_CLAIM_TOKEN` 后，运行：

```sh
node tools/eng/cli.mjs claim-v2 availability TASK-ID
node tools/eng/cli.mjs claim-v2 claim TASK-ID
node tools/eng/cli.mjs claim-v2 renew TASK-ID CURRENT-VERSION
node tools/eng/cli.mjs claim-v2 release TASK-ID CURRENT-VERSION
```

成功和失败均返回 JSON，失败退出非零；服务不可达时不允许降级到无锁领取，
也不尝试旧台账。领取的同方重试不续期；明确续期会返回新版本。
可用性只是查询结果，不能代替领取；权威判定来自领取结果。

云端隔离测试：`node --test tools/eng/tests/claims-v2-entry.test.mjs tools/eng/tests/claims-v2.test.mjs`。
测试通过两个独立 CLI 进程访问同一实际 TLS 服务，覆盖唯一赢家、隔离、
服务重启保留领取、故障拒绝降级、旧版本拒绝以及未经授权拒绝；使用合成任务和证书。
这不代表已部署到真实工位。正式使用前要验证所有工位连到同一个已批准的私有
协调服务，冻结旧写端、验证有效锁兼容和回滚，并完成生产 CLI/策略接入。
