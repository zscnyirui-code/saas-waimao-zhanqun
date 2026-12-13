# 上线差距复盘：6ebaa614 之后的 22 个 PR

**主线编译器能按证书墙的展示顺序生成站内检索文字，数据库查询能读出本人批准回复的投递状态。本期没有查到对应的自动部署回执。** 前者需要重编页面才能影响买家检索，后者只读已有记录，不发信。两者都还缺同一运行版本上的验收。

承接 [#635 的盘点](LAUNCH-GAP-2026-12-13-POST83C481DC.md)。[本期固定区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/6ebaa6141e03f04954d8bbf2ac0da1809bc00201...4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd)为 (6ebaa614, 4b5c4741]，截至 2026-12-13 11:23:41 UTC。沿主线第一父链共 41 笔提交：22 个不同 PR，19 次台账归并。#635 的报告本身在截点后才合入，本期不计；下一期从 4b5c4741 之后起算。

## 上线前按顺序补三份证据

### 1. 确认测试服运行的版本

本期 41 个完整 SHA 分别查询 GitHub Actions 的 `push` 运行，**41 次均返回空列表**。这不说明测试服是否已更新，也不包含手动触发。未访问服务器、重跑工作流或执行部署。

[#619](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/619) 只登记了交给总控的 `DEPLOY-AUTOMERGE-HANDOFF-TEST`，截点状态为 `ready`。它没有修改[部署工作流](../../.github/workflows/deploy.yml)，也不代表触发问题已经修复或服务已经部署。#642 的[重检回读](../../apps/admin/tests/j4-recheck-readback-dot5.test.ts)在隔离数据库中区分了旧版已绑定报告和候选版复检状态，不能代替运行版本验证。

按[部署回执要求](../../infra/deploy/README.md)先核对目标提交与同步、迁移、构建、重启结果。后台健康应返回 200 且数据库正常，匿名访问应返回 401，还须读回版本标记。回执只证明那次运行。进行下面两条验收时还要核对当时运行的 SHA，如是后续版本，需确认包含待验变更。

### 2. 从商户确认商品到买家看到并搜到已发布内容

[#628](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/628) 调整了[站内搜索文字提取](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd/apps/renderer/src/compiler.ts#L915-L925)。手选证书按商户配置顺序收录本地化值，全部模式只取可用的证书事实并按 ID 排序。[离线编译用例](../../apps/renderer/tests/c7-search-certificate-wall.test.ts)覆盖英文与简中、到期当天、调序、全量与增量产物。它不重建已发布的旧页，也不证明外部搜索引擎已经收录。

下一步用同一受控商户导入商品和证书，保存重开、确认有效期、预览、发布。记录商品、事实版本、发布编号和两种语言的页面及索引。调整证书顺序后，重发前旧版应保持不变；重编发布后，从买家浏览器核对展示顺序和站内检索结果，确认未选项或失效项没有混入。同时核实另一家商户不受影响。#632 的双语阶梯价和 #643 的改稿重发是分开的本地验收，不能拼作同一环境的一次验收。

### 3. 从买家询盘到一次授权回复和对应回执

[#525](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/525) 新增[本人回复状态查询](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd/packages/db-repositories/src/own-reply-delivery.ts#L15-L45)，按当前权限和询盘可见性，读取本人最近批准的一条回复。[数据库用例](../../packages/db-repositories/tests/d3-own-reply-delivery-pg.test.ts)区分七种状态：草稿标作 `SENT` 时，投递仍可能是 `QUEUED`；投递的 `SENT` 也不是 `DELIVERED`。#524 只调整英文留资意图识别，#634 的十分钟合并边界和 #633 的首响巡检均不证明买家收信。

下一步在同一版本从买家页提交并重放一次合成询盘，按询盘 ID 核对只入库一次、分配和收件箱可见性。再串起授权人、回复草稿、投递记录和收件回执，核对只回复一次及首响时间。沙盒回执、服务商受理、外部送达应分列，不能把任一项当成另一项。

## 排重与完整性

| 主线差异 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务 | 3 | #525 本人回复投递查询、#524 英文留资意图、#628 证书墙检索 |
| 商户后台 | 2 | #627 品牌标志预检、#637 版本比较去除旧反馈 |
| 仅验收 | 16 | #624 双语对话与内部备注、#625 零余额收件箱、#623 工厂预设、#621 变体分页、#622 证书巡检交接、#626 指标更正、#629 联系方式回退、#631 双设备已读、#633 询盘首响、#630 归因窗口、#638 改单后报价草稿、#642 候选版重检、#634 询盘补充窗口、#643 行内提案重发、#632 阶梯价到期、#641 术语修订预览 |
| 仅登记 | 1 | #619 自动合并后的部署衔接 |

**两条旧阻塞不能当成未实施证据。** #525 和 #524 各带一份登记和一份历史阻塞分片，故 22 个 PR 共新增 24 片，截点均已归并移除。[截点台账](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd/BLOCKERS.md)中 B-021 和 B-022 仍记录无法提交新锁，两项任务仍为 `ready`。对应业务代码、测试和锁均已进入主线；重领前应对照原 PR 和实际差异，不能仅看列表。本报告不修改任务或阻塞状态。

除 #619 外，21 个 PR 各新增一份锁和一个测试文件。合入时与截点的 21 对 Git 对象一致，测试内容的 SHA-256 均与锁匹配。本次核验文件完整性，未重跑业务测试。[原盘点](agents/dot-fleet-briefs.md)未给出完整的逐项评分和权重，无法由 PR 数或测试数重算前台、后台及上线工程百分比。

## 只读复核

在含区间历史的仓库根目录运行。脚本逐行输出提交 SHA、分类和测试路径或归并分片数。Actions 需独立按每个完整 SHA 查询 `GET /repos/zscnyirui-code/saas-waimao-zhanqun/actions/runs?event=push&head_sha=<SHA>`，请求失败不计为空，后续重跑可能改变结果。

```bash
python3 - <<'PY'
import hashlib, json, re, subprocess
lo = '6ebaa6141e03f04954d8bbf2ac0da1809bc00201'
hi = '4b5c47417931fc25111ae3d0d1d4bfe5cc3df4dd'
def git(*args): return subprocess.check_output(['git', *args])
def sha(data): return hashlib.sha256(data).hexdigest()
def check(ok, label):
    if not ok: raise SystemExit('不符：' + label)
manifest = git('rev-list', '--first-parent', '--reverse', lo+'..'+hi)
check(sha(manifest) == '9df58c13e0c20f5715ceacb6a1057abd2e11c572ada803bf76a0be3f89c4bd0d', '提交清单')
groups = {'业务': {525,524,628}, '后台': {627,637}, '登记': {619},
          '验收': {624,625,623,621,622,626,629,631,633,630,638,642,634,643,632,641}}
ledger = {'.eng/events.jsonl','.eng/state.json','DEVELOPMENT.html','PROGRESS.md','TASKS.md','BLOCKERS.md','HANDOVER.md'}
prev, rollups, seen, locks, tests, pending = lo, 0, set(), set(), set(), set()
added = set()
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
    check(n not in seen and len(parents.split())==2 and len(inbox)==1+(n in (524,525)), h)
    check(all(delta[p]=='A' for p in inbox), h)
    check(not added & inbox, h)
    added |= inbox
    pending |= inbox
    seen.add(n)
    L = {p for p in delta if p.startswith('.eng/test-locks/')}
    T = {p for p in delta if p.endswith('.test.ts')}
    S = set(delta)-L-T-inbox
    tag = ('登记' if not S and not T and not L else '验收' if not S
           else '后台' if any(p.endswith('.tsx') for p in S) else '业务')
    check(n in groups[tag] and len(L)==len(T)==int(n!=619), h)
    print(h, n, tag, *sorted(T))
    if n==619: continue
    check(not locks & L and not tests & T, h)
    locks |= L
    tests |= T
    for p in L | T:
        check(delta[p]=='A' and git('rev-parse',h+':'+p)==git('rev-parse',hi+':'+p), p)
    entry, = json.loads(git('show',hi+':'+next(iter(L))))['files']
    check(entry['path'] in T and sha(git('show',hi+':'+entry['path']))==entry['sha256'], h)
state = json.loads(git('show',hi+':.eng/state.json'))
for code, task in [('B-021','D3-OWN-REPLY-DELIVERY-PG'),('B-022','D5-CHAT-EN-LEAD-VARIANTS')]:
    record = state['blockers'][code]
    check(record['status']=='open' and task in record['title'], code)
    check(state['tasks'][task]['status']=='ready' and '.eng/inbox/'+task+'-blocked.json' in added, task)
check(state['tasks']['DEPLOY-AUTOMERGE-HANDOFF-TEST']['status']=='ready', '#619')
counts = len(manifest.splitlines()),len(seen),rollups,len(added),len(locks),len(tests)
check(counts==(41,22,19,24,21,21) and not pending and prev==hi, '总计')
print('提交、PR、归并、分片、锁、测试文件', counts)
PY
```
