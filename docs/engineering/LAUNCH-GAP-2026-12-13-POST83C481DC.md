# 上线差距复盘：83c481dc 后的 22 个 PR 与一次未部署记录

**本期唯一可见的自动部署在同步代码前就已停止。** 商户首发、商品事实确认、买家读页和报价回读都有本地证据，尚不能证明它们在同一已部署版本上连贯可用。

承接 [#613 的截点](LAUNCH-GAP-2026-12-13-POSTE05E90AA.md)，[本期区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/83c481dc3cb4482771db008700945f448f19b528...6ebaa6141e03f04954d8bbf2ac0da1809bc00201)为 (83c481dc, 6ebaa614]，截至 2026-12-13 10:49:35 UTC。主线第一父链 38 笔提交，含 22 个不同 PR、16 次台账归并。排除上期复盘，本期有 7 项业务或后台改动、14 项仅增验收。下一期从 6ebaa614 之后起算。

## 先确认服务运行的是哪一版

逐个完整 SHA 查询 GitHub Actions 的 `push` 运行。**37 笔查询返回空列表，只有 [#609 的合并提交](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/bd7f0576bc0ea4352bdbac254fbb4f70ef8fd4a8) 返回两次运行**。空列表不能证明服务器未部署。两次运行都不构成成功部署：

| 同一提交上的运行 | 查到什么 | 能说明什么 |
| --- | --- | --- |
| [deploy 49098795965，作业 151031911290](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49098795965/job/151031911290) | 检出代码与“准备 SSH”成功，“部署前提不满足”失败。同步代码、装依赖、迁移、构建、重启、健康检查全跳过。 | 本次明确未部署。按[部署工作流](../../.github/workflows/deploy.yml)，准备步骤成功不等于 `ready=true`。[准备脚本](../../infra/deploy/ci-ssh-setup.sh)在缺少部署密钥、初始化标记缺失或版本不符时都可能返回未就绪；可见记录无法判定具体原因。 |
| [eng-ledger-rollup 49098795982](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49098795982) | 已取消。后续主线 `baf2d556` 一次归并了 #609、#606、#608 三份分片。 | 台账是否归并看提交记录；不能把分片归并当作部署，也不能由取消推断分片丢失。 |

**第一优先：运行环境与版本。** 按[部署回执要求](../../infra/deploy/README.md)分别核验测试服、预发的目标与运行 SHA、同步、迁移、构建、重启及健康结果。若用更新版本，先确认其包含待验提交；后台健康不替代买家页面验收。#599 是演练记录读写，#602 是合成巡检恢复，两者均不是在线回执。本期查询不含手动触发；本次未连接服务器、重跑部署或处理密钥。

## 在同一版本上还要接通的两条路径

**第二优先：从商户商品到实际买家页面。** [#614](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/614) 用两户合成商户验证中断续办和首发；[#615](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/615) 中只确认一项时发布返回 422，双确认后才从英简固定详情页和站内索引读到尺寸范围及样品日期；[#616](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/616) 用 13 次预览和 42 次本地 Worker 请求确认双语区块重排在重发后才对买家可见。这是三个独立的进程内场景，不是浏览器走通同一份目录。下一步在已核验环境用受控商户登录，导入原文件，保存并重开商品，确认事实、预览、发布，用买家浏览器追踪同一商品、事实版本、发布编号和双语检索结果。改稿重发前旧版不变，重发后两语一致，另一租户不受影响。#620 的规格与素材分页不能证明关联图片已获公开授权。

**第三优先：从一条买家询盘到一次授权回复及送达回执。** #606 只展示本人到期跟进，#611 只展示生效的询盘通知偏好；二者都不证明已发信。[#617](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/617) 在内存中验证报价草稿跨年重试不换号，合成确认后本地回读为 `VIEWED`，期间没有报价邮件发送；这不是买家实际收件、付款或数据库重启后编号延续的证据。下一步从同一版本的买家页重放一条合成询盘，按询盘编号核对 PostgreSQL 只入库一次、分配与收件箱可见性、授权回复仅一次、首响时间及对应收件回执。沙盒收件与外部送达分开记录。

## 按第一父提交的差异排重

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务 | 4 | #607 后台语言范围解析、#609 渲染动效与性能预算、#608 中文排名声明风险识别、#612 编辑器字段值类型 |
| 商户后台 | 3 | #606 到期跟进、#610 编辑器保存与版本操作、#611 询盘通知偏好 |
| 仅验收 | 14 | #604 周报收件人重新入组、#605 繁中默认导航、#599 演练历史、#600 企业故事更新、#595 商品归档恢复、#603 到期窗口补位、#602 合成探针恢复、#601 向导帮助语言、#614 向导首发、#616 区块重排、#617 跨年报价、#618 推广事件重放、#615 尺寸与日期发布、#620 规格和素材分页 |
| 上期复盘 | 1 | #613，报告与合并时的文件哈希一致，不计入本期功能与验收 |

21 项业务、后台和验收改动各新增一份测试锁，对应 21 个不同测试文件。**从合并到截点，21 对锁和测试文件的 Git 对象均未变，21 个文件的 SHA-256 均匹配。** 本次未重跑业务测试，校验文件完整性不代表测试已在服务器执行。[原盘点](agents/dot-fleet-briefs.md)未提供完整的逐项计分与权重，不能由 PR 数或测试数推算前台、后台、上线工程的新百分比。

## 只读复核

从含两端历史的仓库根目录运行。脚本输出每笔提交的完整 SHA、归类与测试路径或归并分片数。部署查询独立于 Git：对每行完整 SHA 分别请求 `GET /repos/zscnyirui-code/saas-waimao-zhanqun/actions/runs?event=push&head_sha=<SHA>`，核对事件、提交、运行状态和对应作业步骤。请求失败不计为空，后续重跑可能改变查询结果。

```bash
python3 - <<'PY'
import hashlib, json, re, subprocess
lo = '83c481dc3cb4482771db008700945f448f19b528'
hi = '6ebaa6141e03f04954d8bbf2ac0da1809bc00201'
def git(*args): return subprocess.check_output(['git', *args])
def sha(data): return hashlib.sha256(data).hexdigest()
def check(ok, label):
    if not ok: raise SystemExit('不符：' + label)
manifest = git('rev-list', '--first-parent', '--reverse', lo+'..'+hi)
check(sha(manifest) == 'ae26b3a1d3a06b7f9d6335a30b2368692a7046b7517dc414f7ef72fe1ef23c63', '提交清单')
groups = {'业务': {607,609,608,612}, '后台': {606,610,611}, '复盘': {613},
          '验收': {604,605,599,600,595,603,602,601,614,616,617,618,615,620}}
ledger = {'.eng/events.jsonl','.eng/state.json','DEVELOPMENT.html','PROGRESS.md','TASKS.md'}
prev, rollups, seen, locks, tests, pending = lo, 0, set(), set(), set(), set()
for h in manifest.decode().splitlines():
    parents, title = git('show','-s','--format=%P%n%s',h).decode().splitlines()
    check(parents.split()[0] == prev, h)
    delta = {p:s for s,p in (line.split('\t') for line in
             git('diff','--no-renames','--name-status',prev,h).decode().splitlines())}
    prev = h
    inbox = {p for p in delta if p.startswith('.eng/inbox/')}
    if title == 'chore(eng): 自动合并后归并 .eng/inbox/ 分片台账':
        check(inbox and inbox <= pending and set(delta)-inbox <= ledger, h)
        check(all(delta[p]=='D' for p in inbox) and len(parents.split())==1, h)
        rollups += 1
        pending -= inbox
        print(h, '归并', len(inbox))
        continue
    n = int(re.match(r'Merge pull request #(\d+) ', title)[1])
    check(n not in seen and len(parents.split())==2 and len(inbox)==1, h)
    check(all(delta[p]=='A' for p in inbox), h)
    pending |= inbox
    seen.add(n)
    L = {p for p in delta if p.startswith('.eng/test-locks/')}
    T = {p for p in delta if p.endswith('.test.ts')}
    S = set(delta)-L-T-inbox
    tag = ('验收' if not S else '复盘' if all(p.startswith('docs/') for p in S)
           else '后台' if any(p.endswith('.tsx') for p in S) else '业务')
    check(n in groups[tag] and len(L)==len(T)==int(n!=613), h)
    print(h, n, tag, *sorted(T))
    if n==613:
        report='docs/engineering/LAUNCH-GAP-2026-12-13-POSTE05E90AA.md'
        check(h=='5c81401ba10af0be04bb9e6e0b8e5b23a5896f1f' and S=={report}, h)
        for rev in (h,hi):
            check(sha(git('show',rev+':'+report))=='beecb909c1eba6868563bce4a47adbdffada27603a405aaeac390c206b9df371', h)
        continue
    check(not locks & L and not tests & T, h)
    locks |= L
    tests |= T
    for p in L | T:
        check(delta[p]=='A' and git('rev-parse',h+':'+p)==git('rev-parse',hi+':'+p), p)
    entry, = json.loads(git('show',hi+':'+next(iter(L))))['files']
    check(entry['path'] in T and sha(git('show',hi+':'+entry['path']))==entry['sha256'], h)
counts = len(manifest.splitlines()),len(seen),rollups,len(locks),len(tests)
check(counts==(38,22,16,21,21) and not pending and prev==hi, '总计')
print('提交、PR、归并、锁、测试文件', counts)
PY
```
