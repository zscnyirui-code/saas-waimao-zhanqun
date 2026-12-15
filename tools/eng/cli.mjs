#!/usr/bin/env node
// 工程状态系统入口。规格：docs/engineering/ENG-STATE-SPEC.md
import fs from 'node:fs'
import * as backup from './lib/backup.mjs'
import * as cp from './lib/checkpoint.mjs'
import * as claims from './lib/claims.mjs'
import * as gitClaims from './lib/claims-git-v2.mjs'
import { bridgeOpenPrs } from './lib/claims-git-v2-bridge.mjs'
import { detectWorkerRole, directiveSummaryData, evaluateClaimPriorityNotice, formatDirectiveBanner, loadLaunchDirective } from './lib/directive.mjs'
import { gitSummary } from './lib/git.mjs'
import { deriveStateReadOnly } from './lib/readonly.mjs'
import * as rec from './lib/records.mjs'
import { recover, reportText } from './lib/recover.mjs'
import { render } from './lib/render.mjs'
import { ensureInitialized, hasPriorState, initProject, loadState, makeCtx, readEvents, readProject } from './lib/store.mjs'
import * as tk from './lib/tasks.mjs'
import { assertId, conflict, EngError, fail, intOpt, parseArgs, reqOpt, usage } from './lib/util.mjs'
import { audit, repair, verify } from './lib/verify.mjs'

const STATUS_ZH = {
  pending: '等待依赖',
  ready: '就绪',
  in_progress: '进行中',
  interrupted: '已中断',
  under_review: '待审查',
  testing: '测试中',
  failed: '失败',
  blocked: '外部阻塞',
  passed: '已通过',
  completed: '已完成',
}
const taskLine = (t) => `${t.id}  [${t.priority}] ${STATUS_ZH[t.status] ?? t.status}  ${t.title}${t.claimed_by ? `  ←${t.claimed_by}` : ''}`
const problemsText = (ps) => ps.map((p) => `  - ${p.code}${p.subject ? ` · ${p.subject}` : ''}：${p.detail ?? ''}`).join('\n')

const HELP = `用法：node tools/eng/cli.mjs <命令> [参数] [--json] [--root <目录>]

  init / project show|set / status / render / verify / repair / audit / recover
  task add|list|show|set|claim|release|block|unblock|note|dep        next [--local]
  claims list|renew|release       # Git 单任务模式下加 <任务ID>；旧模式仍为 跨分支领取锁（eng-claims 分支，§5.1）
  agent register|heartbeat|finish|list
  test run|record|list          req import|set|list|stats          blocker add|resolve|list
  checkpoint save|list|show|verify|restore|commit
  backup create|list|verify|restore|prune
  env snapshot|check            db set|show            figma upsert|remove|show
  session start|end

规格见 docs/engineering/ENG-STATE-SPEC.md`

/**
 * 校验类命令（verify / audit / checkpoint verify / backup verify）的结果：没过时退出码 5，
 * --json 的外层信封 ok:false 并带 error（§1），校验结果仍原样放在 data 里（problems 照常可读）。
 */
function checked(r, code, message, text) {
  return r.ok ? { data: r, text } : { data: r, text, exitCode: 5, error: { code, message } }
}

/** 每个处理函数返回 { data, text?, exitCode?, error? }；带 error 时 --json 输出 {ok:false,error,data} */
async function dispatch(ctx, pos, o, rest) {
  const [c1, c2, c3, c4, c5] = pos
  const sub = (list) => {
    if (!list.includes(c2)) throw usage(`用法：${c1} ${list.join('|')}`)
  }
  switch (c1) {
    case 'init': {
      const r = initProject(ctx, {
        project_id: assertId(reqOpt(o, 'project-id'), '项目 ID'),
        name: reqOpt(o, 'name'),
        baseline_version: o['baseline-version'],
        baseline_file: o['baseline-file'],
        arch_version: o['arch-version'],
        arch_doc: o['arch-doc'],
        phase: o.phase,
      })
      return { data: r, text: r.created ? `已初始化工程状态：${ctx.p.eng}` : '已经初始化过，未做改动。' }
    }
    case 'project': {
      sub(['show', 'set'])
      // project.json 丢了而原来的状态还在：退出码 3、提示 recover / repair，不能说成“还没有初始化”把人引去 init（§10）
      ensureInitialized(ctx)
      if (c2 === 'show') {
        const p = readProject(ctx)
        if (!p) throw fail('project_missing', '还没有初始化')
        return { data: { project: p }, text: JSON.stringify(p, null, 2) }
      }
      const r = rec.projectSet(ctx, o)
      return {
        data: r,
        text: `项目信息已更新：阶段 ${r.project.phase}，基线 ${r.project.baseline?.version ?? '—'}，架构 ${r.project.architecture?.version ?? '—'}`,
      }
    }
    case 'status': {
      const s = rec.status(ctx)
      const L = [`项目：${s.project?.name}（${s.project?.project_id}）· 阶段 ${s.project?.phase} · 基线 ${s.project?.baseline?.version ?? '—'}`]
      L.push(
        `任务：${
          Object.entries(s.counts)
            .map(([k, n]) => `${STATUS_ZH[k] ?? k} ${n}`)
            .join('，') || '无'
        }`,
      )
      L.push(
        `需求：本轮 ${s.requirements.this_round}，已验证 ${s.requirements.verified}，已验收 ${s.requirements.accepted}，覆盖率 ${(s.requirements.coverage * 100).toFixed(1)}%`,
      )
      if (s.in_progress.length) L.push('进行中：', ...s.in_progress.map((t) => `  ${taskLine(t)}`))
      if (s.interrupted.length) L.push('已中断：', ...s.interrupted.map((t) => `  ${taskLine(t)}`))
      if (s.blockers_open.length) L.push('未解决的阻塞项：', ...s.blockers_open.map((b) => `  ${b.id}（${b.kind}）${b.title}`))
      L.push(`最近检查点：${s.checkpoint_latest ? `${s.checkpoint_latest.id}（${s.checkpoint_latest.saved_at}）${s.checkpoint_latest.note}` : '还没有'}`)
      L.push(
        s.git.available
          ? `Git：${s.git.branch ?? '游离'} @ ${(s.git.head ?? '').slice(0, 10) || '无提交'}，未提交文件 ${s.git.changed_count}`
          : 'Git：不是仓库',
      )
      return applyDirectiveToOutput(ctx, o, { data: s, text: L.join('\n'), compact: true, branch: s.git.branch ?? '' })
    }
    case 'task': {
      sub(['add', 'list', 'show', 'set', 'claim', 'release', 'block', 'unblock', 'note', 'dep'])
      if (c2 === 'add') {
        const r = tk.taskAdd(ctx, o)
        return { data: r, text: `已添加任务 ${taskLine(r.task)}` }
      }
      if (c2 === 'list') {
        const r = tk.taskList(ctx, o)
        return { data: r, text: r.tasks.map(taskLine).join('\n') || '没有符合条件的任务。' }
      }
      if (c2 === 'dep') {
        const r = tk.taskDep(ctx, c3, c4, c5)
        return { data: r, text: `任务 ${r.task.id} 的依赖：${r.task.deps.join('、') || '无'}（当前 ${STATUS_ZH[r.task.status]}）` }
      }
      if (!c3) throw usage(`用法：task ${c2} <ID> …`)
      if (c2 === 'show') {
        const r = tk.taskShow(ctx, c3)
        const t = r.task
        const L = [taskLine(t), `  类型 ${t.kind} · 依赖 ${t.deps.join('、') || '无'} · 模块 ${t.module ?? '—'} · 尝试 ${t.attempts} 次`]
        if (t.accept) L.push(`  验收：${t.accept}`)
        if (t.fps?.length) L.push(`  功能点：${t.fps.join('、')}`)
        if (t.evidence?.length) L.push(`  证据：${t.evidence.join('、')}`)
        if (t.checkpoint) L.push(`  检查点：${t.checkpoint}`)
        if (r.lock) L.push(`  锁：${r.lock.agent}（会话 ${r.lock.session}，心跳 ${r.lock.heartbeat_at}，有效期 ${r.lock.ttl_sec} 秒）`)
        for (const n of t.notes || []) L.push(`  · ${n.ts} ${n.actor}：${n.text}`)
        return { data: r, text: L.join('\n') }
      }
      if (c2 === 'claim') return taskClaimWithRemote(ctx, c3, o)
      const fns = { set: tk.taskSet, release: tk.taskRelease, block: tk.taskBlock, unblock: tk.taskUnblock, note: tk.taskNote }
      if (c2 === 'release' && gitClaims.enabled()) {
        if (o['no-remote-claim']) throw fail('claims_mode_required', '不能跳过 Git 单任务领取')
        return gitClaims.withTaskGuard(ctx, c3, () => {
          const cfg = gitClaims.config(ctx)
          const prior = gitClaims.checkMany(ctx, cfg, [c3]).get(c3)
          if (prior && !prior.mine) throw conflict('claimed_elsewhere', '任务已有其他会话的有效领取')
          const r = tk.taskRelease(ctx, c3, o)
          r.remote_claim = gitClaims.change(ctx, cfg, c3, 'release')
          return { data: r, text: taskLine(r.task) }
        })
      }
      const r = fns[c2](ctx, c3, o)
      let tail = r.renewed ? '（已续期）' : ''
      if (c2 === 'release') {
        // 放弃任务时一并撤掉跨分支领取，别人马上就能领（§5.1）；联网失败只提示，6 小时后也会自动过期
        const cfg = claims.claimsConfig(ctx)
        if (cfg.enabled && !o['no-remote-claim']) {
          const x = claims.release(ctx, cfg, c3, { branch: claims.currentBranch(ctx), agent: o.agent })
          r.remote_claim = x
          tail += x.ok ? (x.released ? `；已撤销 ${cfg.branch} 上的领取` : '') : `；没能撤销 ${cfg.branch} 上的领取（${x.error}），它会在过期后自动失效`
        }
      }
      return { data: r, text: `${taskLine(r.task)}${tail}` }
    }
    case 'next':
      return nextWithRemote(ctx, o)
    case 'claims': {
      sub(['list', 'renew', 'release'])
      if (gitClaims.enabled()) {
        if (!c3) throw usage('用法：claims list|renew|release <任务ID>（Git 单任务模式）')
        const cfg = gitClaims.config(ctx)
        if (c2 === 'list') {
          const record = gitClaims.checkMany(ctx, cfg, [c3]).get(c3)
          return { data: { task: c3, held: !!record, mine: record?.mine ?? false }, text: record ? '任务已领取' : '任务未领取' }
        }
        const r = gitClaims.withTaskGuard(ctx, c3, () => gitClaims.change(ctx, cfg, c3, c2))
        return { data: r, text: c2 === 'renew' ? '领取已续期' : (r.released ? '领取已撤销' : '没有有效领取') }
      }
      const cfg = claims.claimsConfig(ctx)
      if (!cfg.enabled) throw fail('claims_disabled', `跨分支领取锁未启用：${cfg.reason}`)
      const branch = claims.currentBranch(ctx)
      if (c2 === 'list') {
        const f = claims.fetchClaims(ctx, cfg)
        if (!f.ok) throw fail('claims_unreachable', `没能读取 ${cfg.branch}：${f.error}`)
        const list = Object.values(f.doc.claims).filter(claims.isRecord).map((c) => ({
          ...c,
          expired: claims.isExpired(c),
          expires_at: claims.expiresAt(c),
          mine: claims.isMine(c, { branch }),
        }))
        const active = o.all ? list : list.filter((c) => !c.expired)
        return {
          data: { branch, claims: active },
          text:
            active
              .map(
                (c) =>
                  `${c.task}  ${c.expired ? '已过期' : '有效'}  ${c.agent}  ${c.branch ?? '—'}  心跳 ${c.heartbeat_at}  到期 ${c.expires_at}${c.mine ? '  （本分支）' : ''}`,
              )
              .join('\n') || '没有有效的领取。',
        }
      }
      if (c2 === 'renew') {
        const r = claims.renew(ctx, cfg, { branch, agent: o.agent })
        if (!r.ok) throw fail(r.code, r.error)
        return { data: r, text: r.renewed.length ? `已续期：${r.renewed.join('、')}` : '本分支名下没有有效的领取。' }
      }
      if (!c3) throw usage('用法：claims release <ID> [--agent <agentId>]')
      const r = claims.release(ctx, cfg, c3, { branch, agent: o.agent })
      if (!r.ok) throw fail(r.code, r.error)
      if (r.holder)
        throw conflict('claimed_elsewhere', `任务 ${c3} 的领取属于 ${r.holder.agent}（分支 ${r.holder.branch}），不能替它撤销`, { holder: r.holder })
      return { data: r, text: r.released ? `已撤销 ${c3} 的领取` : `${c3} 没有领取记录` }
    }
    case 'agent': {
      sub(['register', 'heartbeat', 'finish', 'list'])
      if (c2 === 'list') {
        const r = tk.agentList(ctx, o)
        return {
          data: r,
          text: r.agents.map((a) => `${a.id}  ${a.status}  ${a.role}  任务 ${a.task}  心跳 ${a.heartbeat_at}`).join('\n') || '没有 Agent 记录。',
        }
      }
      const r = { register: tk.agentRegister, heartbeat: tk.agentHeartbeat, finish: tk.agentFinish }[c2](ctx, o)
      return {
        data: r,
        text: `Agent ${r.agent.id}：${r.agent.status}（任务 ${r.agent.task}）${r.interrupted_tasks?.length ? `；已中断任务 ${r.interrupted_tasks.join('、')}` : ''}`,
      }
    }
    case 'test': {
      sub(['run', 'record', 'list'])
      if (c2 === 'list') {
        const r = rec.testList(ctx, o)
        return { data: r, text: r.runs.map((x) => `${x.id}  ${x.result}  ${x.task}  ${x.suite}  ${x.recorded_at}`).join('\n') || '没有测试记录。' }
      }
      if (c2 === 'record') {
        const r = rec.testRecord(ctx, o)
        return { data: r, text: `已记录 ${r.run.id}：${r.run.suite} ${r.run.result}` }
      }
      const r = await rec.testRun(ctx, o, rest)
      return {
        data: { run: r.run },
        text: `\n已记录 ${r.run.id}：${r.run.suite} ${r.run.result}（${r.run.duration_ms} 毫秒，日志 .eng/${r.run.log}）`,
        exitCode: r.exitCode,
      }
    }
    case 'req': {
      sub(['import', 'set', 'list', 'stats'])
      if (c2 === 'import') {
        const r = rec.reqImport(ctx, o)
        return { data: r, text: `功能点 ${r.total} 个：新增 ${r.added}，更新 ${r.updated}` }
      }
      if (c2 === 'set') {
        if (!c3) throw usage('用法：req set <功能点> …')
        const r = rec.reqSet(ctx, c3, o)
        return { data: r, text: `${r.requirement.id} ${r.requirement.title}：${r.requirement.status}` }
      }
      if (c2 === 'list') {
        const r = rec.reqList(ctx, o)
        return { data: r, text: r.requirements.map((x) => `${x.id}  ${x.status}  ${x.title}`).join('\n') || '没有符合条件的功能点。' }
      }
      const r = rec.reqStats(ctx)
      return {
        data: r,
        text: `功能点 ${r.total} 个，本轮 ${r.this_round} 个，覆盖率 ${(r.coverage * 100).toFixed(1)}%\n${Object.entries(r.by_status)
          .map(([k, n]) => `  ${k}: ${n}`)
          .join('\n')}`,
      }
    }
    case 'blocker': {
      sub(['add', 'resolve', 'list'])
      if (c2 === 'list') {
        const r = rec.blockerList(ctx, o)
        return { data: r, text: r.blockers.map((b) => `${b.id}  ${b.status}  （${b.kind}）${b.title}`).join('\n') || '没有阻塞项。' }
      }
      if (c2 === 'resolve' && !c3) throw usage('用法：blocker resolve <ID>')
      const r = c2 === 'add' ? rec.blockerAdd(ctx, o) : rec.blockerResolve(ctx, c3, o)
      return { data: r, text: `${r.blocker.id}（${r.blocker.kind}）${r.blocker.title}：${r.blocker.status}` }
    }
    case 'checkpoint': {
      sub(['save', 'list', 'show', 'verify', 'restore', 'commit'])
      if (c2 === 'save') {
        const r = cp.checkpointSave(ctx, {
          note: o.note,
          task: o.task,
          trigger: o.trigger,
          todo: o.todo,
          commit: !!o.commit,
          wip: !!o.wip,
          noGit: !!o['no-git'],
          ifChanged: !!o['if-changed'],
        })
        let receipt
        if (gitClaims.enabled()) {
          // --if-changed 可能沿用另一任务的检查点；只对本次明确指定的任务续期。
          const task = o.task
          receipt = o['no-git'] || !task ? { status: 'not_due' } : checkpointGitRenewal(ctx, task)
        } else if (!o['no-git']) renewClaimsQuietly(ctx)
        const g = r.checkpoint.git
        const tail = r.skipped
          ? '（没有变化，沿用上一个）'
          : g.write_error
            ? `；Git 未写入：${g.write_error}`
            : r.commit
              ? `；提交 ${r.commit.slice(0, 10)}，标签 ${g.tag}`
              : r.wip_commit
                ? `；未提交内容已保全到 ${g.wip_ref}`
                : ''
        const renewalText = receipt ? `；领取续期：${RENEWAL_TEXT[receipt.status]}${receipt.code ? `（${receipt.code}）` : ''}` : ''
        return { data: receipt ? { ...r, claim_renewal: receipt } : r, text: `检查点 ${r.checkpoint.id}：${r.checkpoint.note}${tail}${renewalText}` }
      }
      if (c2 === 'list') {
        const all = Object.values(loadState(ctx).checkpoints).sort((a, b) => (a.id < b.id ? -1 : 1))
        const list = o.last !== undefined ? all.slice(-intOpt(o, 'last', 10)) : all
        return { data: { checkpoints: list }, text: list.map((c) => `${c.id}  ${c.saved_at}  ${c.trigger}  ${c.note}`).join('\n') || '还没有检查点。' }
      }
      if (c2 === 'verify') {
        const id = c3 || cp.latestCheckpointId(loadState(ctx))
        if (!id) throw fail('not_found', '还没有检查点')
        assertId(id, '检查点 ID')
        const r = cp.checkpointVerify(ctx, id)
        return checked(
          r,
          'checkpoint_verify_failed',
          `检查点 ${id} 校验未通过（${r.problems.length} 处）`,
          r.ok
            ? `检查点 ${id} 完好${r.drift ? `；之后的提交 ${r.drift.commits_since ?? '未知'} 个，未提交文件 ${r.drift.dirty_files} 个` : ''}`
            : `检查点 ${id} 校验未通过：\n${problemsText(r.problems)}`,
        )
      }
      if (!c3) throw usage(`用法：checkpoint ${c2} <CP>`)
      assertId(c3, '检查点 ID')
      if (c2 === 'show') {
        const m = cp.readManifest(ctx, c3)
        return { data: { checkpoint: m }, text: JSON.stringify(m, null, 2) }
      }
      if (c2 === 'restore') {
        const r = cp.checkpointRestore(ctx, c3, o.to)
        return { data: r, text: `检查点 ${c3} 的内容已取回到 ${r.restored_to}（来源：${r.source}，提交 ${r.commit.slice(0, 10)}）。当前工作区没有被改动。` }
      }
      const r = cp.checkpointCommit(ctx, c3)
      return {
        data: r,
        text: r.git_written
          ? `检查点 ${c3} 的 Git 部分已补上${r.commit ? `：提交 ${r.commit.slice(0, 10)}` : ''}`
          : `仍未能写入 Git：${r.checkpoint.git.write_error}`,
      }
    }
    case 'verify': {
      const r = verify(ctx)
      return checked(
        r,
        'verify_failed',
        `状态文件有 ${r.problems.length} 处问题，运行 repair 修复`,
        r.ok
          ? `状态文件完好：${r.events} 条事件${r.warnings.length ? `\n提示：\n${problemsText(r.warnings)}` : ''}`
          : `状态文件有问题：\n${problemsText(r.problems)}\n运行 repair 修复。`,
      )
    }
    case 'repair': {
      const r = repair(ctx, o)
      const left = r.remaining_problems?.length ? `\n仍有问题（repair 管不了，需要手工处理）：\n${problemsText(r.remaining_problems)}` : ''
      return {
        data: r,
        text: `${r.actions.length ? `已修复：\n${r.actions.map((a) => `  - ${a}`).join('\n')}` : left ? 'repair 没有可做的修复。' : '没有需要修复的地方。'}${left}`,
      }
    }
    case 'audit': {
      const r = audit(ctx)
      return checked(
        r,
        'audit_failed',
        `状态记录与实际有 ${r.problems.length} 处不一致`,
        r.ok ? '状态记录与实际一致。' : `发现 ${r.problems.length} 处不一致：\n${problemsText(r.problems)}`,
      )
    }
    case 'recover': {
      const r = recover(ctx, o)
      return applyDirectiveToOutput(ctx, o, { data: r, text: reportText(ctx, r), compact: false })
    }
    case 'render': {
      const r = render(ctx)
      return { data: r, text: r.changed.length ? `已更新：${r.changed.join('、')}` : '文档已是最新，没有变化。' }
    }
    case 'env': {
      sub(['snapshot', 'check'])
      if (c2 === 'snapshot') {
        const r = rec.envSnapshot(ctx)
        return { data: r, text: r.changed ? '已记录新的环境快照。' : '环境没有变化，未写入新记录。' }
      }
      const r = rec.envCheck(ctx)
      return {
        data: r,
        text: [
          r.diffs.length ? `与上次记录的差异：\n${r.diffs.map((d) => `  - ${d.tool}：${d.was} → ${d.now}`).join('\n')}` : '工具版本与上次记录一致。',
          r.missing.length ? `缺失：${r.missing.join('、')}` : '依赖目录齐全。',
        ].join('\n'),
      }
    }
    case 'db': {
      sub(['set', 'show'])
      const r = c2 === 'set' ? rec.dbSet(ctx, o) : rec.dbShow(ctx)
      return {
        data: r,
        text: Object.keys(r.db).length
          ? `迁移版本 ${r.db.migration_version ?? '未记录'}；迁移时间 ${r.db.migrated_at ?? '未记录'}；最近备份 ${r.db.backup_at ?? '未记录'}`
          : '还没有数据库记录。',
      }
    }
    case 'figma': {
      sub(['upsert', 'remove', 'show'])
      if (c2 === 'upsert') {
        const r = rec.figmaUpsert(ctx, o)
        return { data: r, text: `已登记 ${r.kind} ${r.item.id}` }
      }
      if (c2 === 'remove') {
        const r = rec.figmaRemove(ctx, o)
        return { data: r, text: `已移除 ${r.removed}` }
      }
      const r = rec.figmaShow(ctx)
      return {
        data: r,
        text: `文件 ${r.files.length}，页面 ${r.pages.length}，组件 ${r.components.length}，令牌集 ${r.token_sets.length}。\n记录只是线索：动手前必须回到真实的 Figma 核对。`,
      }
    }
    case 'backup': {
      sub(['create', 'list', 'verify', 'restore', 'prune'])
      // 要读 project.json 的两个子命令：丢失时同样提示 recover / repair（§10）；verify、restore 用来取回状态，不拦
      if (c2 === 'create' || c2 === 'prune') ensureInitialized(ctx)
      if (c2 === 'create') {
        const r = backup.backupCreate(ctx, o)
        return {
          data: r,
          text: `备份 ${r.backup.id} 已生成：${r.backup.dir}（${(r.backup.size / 1024).toFixed(0)} KB，${r.backup.has_db ? '含' : '不含'}数据库）${r.manifest.excluded_secrets.length ? `\n已排除密钥文件：${r.manifest.excluded_secrets.join('、')}` : ''}${r.manifest.notes.length ? `\n注意：${r.manifest.notes.join('；')}` : ''}`,
        }
      }
      if (c2 === 'list') {
        const r = backup.backupList(ctx, o)
        return { data: r, text: r.backups.map((b) => `${b.id}  ${b.created_at}  ${b.exists ? '在' : '已不在磁盘上'}  ${b.dir}`).join('\n') || '还没有备份。' }
      }
      if (c2 === 'verify') {
        const r = backup.backupVerify(ctx, c3)
        return checked(
          r,
          'backup_verify_failed',
          `备份校验未通过（${r.problems?.length ?? 0} 处）`,
          r.ok ? `备份完好（${r.files} 个文件）` : `备份校验未通过：\n${problemsText(r.problems)}`,
        )
      }
      if (c2 === 'restore') {
        const r = backup.backupRestore(ctx, c3, o)
        return { data: r, text: `已恢复到 ${r.restored_to}；其中的状态文件${r.verify_ok ? '校验通过' : '校验未通过'}。原项目目录没有被改动。` }
      }
      const r = backup.backupPrune(ctx, o)
      return { data: r, text: `保留 ${r.kept} 份，删除 ${r.removed.length} 份。` }
    }
    case 'session': {
      sub(['start', 'end'])
      if (c2 === 'start') return sessionStart(ctx)
      try {
        const r = cp.checkpointSave(ctx, { note: '会话结束自动保存', trigger: 'session_end' })
        return { data: { checkpoint: r.checkpoint.id }, text: `已保存检查点 ${r.checkpoint.id}` }
      } catch (e) {
        return { data: { checkpoint: null, error: e.message }, text: `未能保存检查点：${e.message}` }
      }
    }
    default:
      throw usage(HELP)
  }
}

/**
 * 读取仓库内 Git 自动下发的作战令（docs/engineering/agents/launch-directive.json），注入到 CLI 文本与 JSON 输出。
 * 仓库内无该文件时原样返回（保证既有隔离测试 100% 向后兼容）。
 */
function applyDirectiveToOutput(ctx, o, { data, text, task = null, compact = false, branch = '' } = {}) {
  const directive = loadLaunchDirective(ctx.root)
  if (!directive) return { data, text }
  const currentBranch = branch || claims.currentBranch(ctx) || ''
  const role = detectWorkerRole({ agent: o?.agent, actor: o?.actor ?? ctx.actor, branch: currentBranch })
  const banner = formatDirectiveBanner(directive, { role, compact })
  const summary = directiveSummaryData(directive, role)
  if (task) {
    let openP0Tasks = []
    try {
      openP0Tasks = Object.values(loadState(ctx).tasks ?? {})
    } catch {}
    const notice = evaluateClaimPriorityNotice(directive, { role, task, openP0Tasks })
    const nextData = data && typeof data === 'object' ? { ...data, directive: { ...summary, priority_warning: notice.warn ? notice.text : null } } : data
    const parts = [text, ...(notice.warn ? ['', notice.text] : []), ...(banner ? ['', banner] : [])]
    return { data: nextData, text: parts.join('\n') }
  }
  const nextData = data && typeof data === 'object' ? { ...data, directive: summary } : data
  const nextText = banner ? `${banner}\n\n${text}` : text
  return { data: nextData, text: nextText }
}

/**
 * task claim：先在 eng-claims 分支上抢跨分支领取锁（原子：推送只能快进），抢到了再做本地认领（§5.1）。
 * 本地认领失败时撤掉刚抢到的远端领取。没有远端或 ENG_CLAIMS=off 时与原来一样只做本地认领。
 */
async function taskClaimWithRemote(ctx, id, o) {
  assertId(id, '任务 ID')
  if (gitClaims.enabled()) {
    if (o['no-remote-claim']) throw fail('claims_mode_required', '不能跳过 Git 单任务领取')
    assertId(reqOpt(o, 'agent'), 'Agent ID')
    const cfg = gitClaims.config(ctx)
    const ttl = intOpt(o, 'claim-ttl', claims.DEFAULT_CLAIM_TTL_SEC)
    tk.taskShow(ctx, id)
    const branch = claims.currentBranch(ctx)
    const p = cfg.bridge ? bridgeOpenPrs(ctx, cfg) : await claims.openPrs(claims.claimsConfig(ctx))
    if (!p.ok) throw fail('claims_unreachable', '无法核对已开 PR；未登记领取')
    if (p.prs.some(pr => pr.head !== branch && claims.titleMentions(pr.title, id)))
      throw conflict('claimed_elsewhere', '任务已有另一工作分支的开放 PR')
    return gitClaims.withTaskGuard(ctx, id, () => {
      const acquired = gitClaims.change(ctx, cfg, id, 'acquire', { ttl })
      let r
      try { r = tk.taskClaim(ctx, id, o) } catch (error) {
        if (acquired.created) {
          try { gitClaims.change(ctx, cfg, id, 'release', { expected: acquired.commit }) } catch {
            process.stderr.write('本地领取未完成；单任务远端领取需核对\n')
          }
        }
        throw error
      }
      r.remote_claim = acquired.created ? acquired : gitClaims.change(ctx, cfg, id, 'renew', { ttl })
      return applyDirectiveToOutput(ctx, o, {
        data: r,
        text: `${taskLine(r.task)}；已登记 Git 单任务领取`,
        task: r.task,
        compact: true,
        branch,
      })
    })
  }
  const cfg = claims.claimsConfig(ctx)
  const remoteOn = cfg.enabled && !o['no-remote-claim']
  let remote = null
  const branch = remoteOn ? claims.currentBranch(ctx) : null
  if (remoteOn) {
    const agent = assertId(reqOpt(o, 'agent'), 'Agent ID')
    tk.taskShow(ctx, id) // 任务不存在时先报 not_found，不去远端占位
    remote = claims.acquire(ctx, cfg, id, { agent, branch, ttl: intOpt(o, 'claim-ttl', claims.DEFAULT_CLAIM_TTL_SEC), actor: o.actor })
    if (!remote.ok && remote.code === 'claims_corrupt') throw fail(remote.code, `${cfg.branch} 上的 claims.json 损坏，拒绝写入，请人工修复`)
    if (!remote.ok)
      throw fail(
        remote.code,
        `没能在 ${cfg.branch} 分支上登记领取：${remote.error}。网络恢复后重试；只有确认没有别的 Agent 在并行开发时，才可加 --no-remote-claim 只做本地认领`,
      )
    if (remote.taken) {
      const h = remote.holder
      throw conflict(
        'claimed_elsewhere',
        `任务 ${id} 已由 ${h.agent} 在分支 ${h.branch ?? '—'} 领取（心跳 ${h.heartbeat_at}，${claims.expiresAt(h)} 前有效），换一个任务`,
        { holder: h },
      )
    }
  }
  let r
  try {
    r = tk.taskClaim(ctx, id, o)
  } catch (e) {
    if (remote?.written && !remote.renewed) {
      const back = claims.release(ctx, cfg, id, { branch, agent: o.agent })
      if (!back.ok || !back.released)
        process.stderr.write(`注意：本地认领失败，但没能撤掉刚在 ${cfg.branch} 登记的 ${id}（${back.error ?? '记录已变'}）；请运行 claims release ${id}，否则它要到过期才失效\n`)
    }
    throw e
  }
  if (remote) r.remote_claim = { branch: cfg.branch, claim: remote.claim, renewed: remote.renewed, took_over: remote.took_over }
  const tail = remote ? `；已在 ${cfg.branch} 登记领取（${claims.expiresAt(remote.claim)} 前有效）。马上提交、推送并开标题含 [${id}] 的草稿 PR` : ''
  return applyDirectiveToOutput(ctx, o, {
    data: r,
    text: `${taskLine(r.task)}${r.renewed ? '（已续期）' : ''}${tail}`,
    task: r.task,
    compact: true,
    branch: branch ?? '',
  })
}

/** next：本地就绪列表再去掉 eng-claims 上别的分支领着的、以及已有别人开着 PR 的任务（§4.2、§5.1） */
async function nextWithRemote(ctx, o) {
  const limit = intOpt(o, 'limit', 10)
  if (gitClaims.enabled()) {
    if (o.local) throw fail('claims_mode_required', '不能跳过 Git 单任务领取')
    const authority = gitClaims.config(ctx)
    const r = tk.next(ctx, { ...o, limit: 100000 })
    const ids = [...new Set([...r.ready, ...r.resumable].map(t => t.id))]
    const locks = gitClaims.checkMany(ctx, authority, ids)
    const branch = claims.currentBranch(ctx)
    const p = authority.bridge ? bridgeOpenPrs(ctx, authority) : await claims.openPrs(claims.claimsConfig(ctx))
    if (!p.ok) throw fail('claims_unreachable', '无法核对已开 PR；未返回可领取任务')
    const keep = (t) => (!locks.get(t.id) || locks.get(t.id).mine) &&
      !p.prs.some(pr => pr.head !== branch && claims.titleMentions(pr.title, t.id))
    r.ready = r.ready.filter(keep).slice(0, limit)
    r.resumable = r.resumable.filter(keep).slice(0, limit)
    return applyDirectiveToOutput(ctx, o, {
      data: r,
      text: [...r.resumable, ...r.ready].map(taskLine).join('\n') || '没有可领取任务。',
      compact: false,
      branch,
    })
  }
  const cfg = claims.claimsConfig(ctx)
  const remoteOn = cfg.enabled && !o.local
  const r = tk.next(ctx, remoteOn ? { ...o, limit: 100000 } : o)
  const L = []
  if (remoteOn) {
    const ids = [...r.ready, ...r.resumable].map((t) => t.id)
    const { taken, info } = await claims.takenElsewhere(ctx, cfg, ids, { agent: o.agent })
    const keep = (t) => !taken.has(t.id)
    r.taken = [...taken].map(([id, v]) => ({ id, ...v }))
    r.ready = r.ready.filter(keep).slice(0, limit)
    r.resumable = r.resumable.filter(keep).slice(0, limit)
    r.remote = info
    for (const w of info.warnings) L.push(`⚠ ${w}（列表可能含别人正在做的任务，领取时仍会经 ${cfg.branch} 把关）`)
    if (r.taken.length)
      L.push(
        '已被别处占着（不要领）：',
        ...r.taken.map((t) => `  ${t.id}  ${t.via === 'claim' ? `${t.agent} @ ${t.branch}，${t.expires_at} 前有效` : `PR #${t.pr}（${t.branch}）`}`),
      )
  }
  if (r.resumable.length) L.push('可接续（中断或失败）：', ...r.resumable.map((t) => `  ${taskLine(t)}`))
  L.push('就绪：', ...(r.ready.length ? r.ready.map((t) => `  ${taskLine(t)}`) : ['  无']))
  return applyDirectiveToOutput(ctx, o, { data: r, text: L.join('\n'), compact: false })
}

const RENEWAL_TEXT = {
  not_due: '无需续期',
  renewed: '已续期',
  no_active_own_claim: '没有本分支可续期的有效领取',
  unverifiable: '无法核实，请核对领取',
}

const RENEWAL_ERROR_CODES = new Set(['claims_corrupt', 'claims_unreachable', 'claims_contended', 'claims_cutover_required', 'claims_identity_required'])

/** 此时本地检查点已保存。回执只含状态和固定错误码，不带租约、身份或 Git 原始诊断。 */
function checkpointGitRenewal(ctx, task) {
  try {
    const cfg = gitClaims.config(ctx)
    const record = gitClaims.checkMany(ctx, cfg, [task]).get(task)
    if (!record?.mine) return { status: 'no_active_own_claim' }
    if (record.expiry - Date.now() >= (claims.DEFAULT_CLAIM_TTL_SEC - claims.RENEW_AFTER_SEC) * 1000) return { status: 'not_due' }
    gitClaims.withTaskGuard(ctx, task, () => gitClaims.change(ctx, cfg, task, 'renew'))
    return { status: 'renewed' }
  } catch (e) {
    // 核对到实际写入之间，租约可能已到期或易主。
    if (e instanceof EngError && ['claim_not_current', 'claimed_elsewhere'].includes(e.code)) return { status: 'no_active_own_claim' }
    const code = e instanceof EngError && RENEWAL_ERROR_CODES.has(e.code) ? e.code : 'claim_renewal_unverified'
    return { status: 'unverifiable', code }
  }
}

/** 检查点保存后顺带续期本分支在 eng-claims 上的领取（只在心跳超过 30 分钟时联网）；失败不影响命令 */
function renewClaimsQuietly(ctx) {
  try {
    const cfg = claims.claimsConfig(ctx)
    if (cfg.enabled) claims.renewIfDue(ctx, cfg)
  } catch (e) {
    if (process.env.ENG_DEBUG) process.stderr.write(`续期跨分支领取失败：${e?.message ?? e}\n`)
  }
}

/** 按会话续期任务锁；失败（目录不存在、没有权限等）一律不影响命令本身 */
function renewQuietly(ctx, waitMs) {
  try {
    tk.renewSessionLocks(ctx, { waitMs })
  } catch (e) {
    if (process.env.ENG_DEBUG) process.stderr.write(`续期任务锁失败：${e?.message ?? e}\n`)
  }
}

/** 会话启动 Hook：不写事件、极快、永不失败（本会话任务锁的续期在 main 里统一做） */
function sessionStart(ctx) {
  try {
    const projectLost = !fs.existsSync(ctx.p.project)
    if (projectLost && !hasPriorState(ctx)) return { data: { initialized: false }, text: '[工程状态] 这个目录还没有初始化工程状态系统。' }
    const L = []
    const flags = {}
    let project = null
    if (projectLost) {
      // project.json 丢了、原来的状态还在：这是状态损坏，不是没初始化——先 recover / repair，不要 init（§10、§12）
      flags.project_missing = true
      L.push(
        '[工程状态] ⚠ .eng/project.json 丢失，但 .eng/ 里原来的状态还在：这是状态损坏，不是没初始化。先运行 node tools/eng/cli.mjs recover（会尝试从 Git 或检查点取回）或 repair；不要运行 init——它会新建一份，丢掉原来的阶段、基线与备份配置。',
      )
    } else {
      let why = null
      try {
        project = readProject(ctx)
        if (!project || typeof project !== 'object' || Array.isArray(project)) why = '内容不是 JSON 对象'
      } catch (e) {
        why = e.message
      }
      if (why) {
        project = null
        flags.project_unparseable = true
        L.push(
          `[工程状态] ⚠ .eng/project.json 已损坏（${why}）。先运行 node tools/eng/cli.mjs recover 或 repair（能从 Git 或检查点取回就取回）；不要运行 init。`,
        )
      }
    }
    const ev = readEvents(ctx)
    if (ev.broken) {
      L.push(`[工程状态] ⚠ 事件日志损坏（${ev.broken.detail}）。先运行：node tools/eng/cli.mjs repair`)
      return { data: { initialized: true, corrupted: true, ...flags }, text: L.join('\n') }
    }
    const state = deriveStateReadOnly(ctx, ev.events)
    const counts = {}
    const tasks = Object.values(state.tasks)
    for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
    const g = gitSummary(ctx.root, { maxFiles: 5 })
    const cpId = cp.latestCheckpointId(state)
    // project.json 读不到时，项目名取事件日志第一条 project.init 记的
    const name = project?.name ?? ev.events.find((e) => e.type === 'project.init')?.data?.name ?? '（项目信息缺失）'
    L.push(`[工程状态] ${name} · 需求基线 ${project?.baseline?.version ?? '—'} · 阶段 ${project?.phase ?? '—'}`)
    L.push(
      `任务：${
        Object.entries(counts)
          .map(([k, n]) => `${STATUS_ZH[k] ?? k} ${n}`)
          .join('，') || '（空）'
      }`,
    )
    const active = tasks.filter((t) => ['in_progress', 'under_review', 'testing', 'interrupted'].includes(t.status))
    if (active.length)
      L.push(
        `上次未收尾的任务：${active
          .slice(0, 8)
          .map((t) => `${t.id}（${STATUS_ZH[t.status]}）`)
          .join('、')}`,
      )
    L.push(`最近检查点：${cpId ? `${cpId}（${state.checkpoints[cpId].saved_at}）${state.checkpoints[cpId].note}` : '还没有'}`)
    if (g.available && g.dirty) L.push(`工作区有 ${g.changed_count} 个未提交的文件。`)
    const open = Object.values(state.blockers).filter((b) => b.status === 'open').length
    if (open) L.push(`有 ${open} 个阻塞项等所有者处理（见 BLOCKERS.md）。`)
    L.push(
      project
        ? '→ 新会话先恢复，不要重新规划：使用 project-recovery 技能，或运行 `node tools/eng/cli.mjs recover`，然后按它给出的“下一步”继续。'
        : '→ 先按上面的提示运行 `node tools/eng/cli.mjs recover` 取回 project.json，再按它给出的“下一步”继续；不要重新规划，也不要 init。',
    )
    return { data: { initialized: true, ...flags, counts, checkpoint_latest: cpId, dirty: g.dirty }, text: L.join('\n') }
  } catch (e) {
    return { data: { initialized: true, error: e.message }, text: `[工程状态] 读取失败：${e.message}。请运行 node tools/eng/cli.mjs verify` }
  }
}

async function main() {
  let json = process.argv.includes('--json')
  try {
    const { pos, opts, rest } = parseArgs(process.argv.slice(2))
    json = !!opts.json
    if (opts.help || pos.length === 0) {
      process.stdout.write(json ? `${JSON.stringify({ ok: true, data: { help: HELP } })}\n` : `${HELP}\n`)
      return 0
    }
    const ctx = makeCtx(opts)
    // 领取相关的命令：远端已切到 Git 单任务领取就自动用它，身份自动生成（不必人工配环境变量）
    if (['task', 'next', 'claims'].includes(pos[0])) gitClaims.autoConfigure(ctx.root)
    // 本会话的任务锁随任何命令自动续期（§5）；会话启动 Hook 要 1 秒内返回，只等很短的时间
    const hook = pos[0] === 'session' && pos[1] === 'start'
    const started = Date.now()
    renewQuietly(ctx, hook ? 300 : 2000)
    const r = await dispatch(ctx, pos, opts, rest)
    // 跑了很久的命令（test run、backup create 等）结束时再续一次
    if (!hook && Date.now() - started > 60_000) renewQuietly(ctx, 2000)
    if (json) process.stdout.write(`${JSON.stringify(r.error ? { ok: false, error: r.error, data: r.data ?? {} } : { ok: true, data: r.data ?? {} })}\n`)
    else if (r.text) process.stdout.write(`${r.text}\n`)
    return r.exitCode ?? 0
  } catch (e) {
    const code = e instanceof EngError ? e.code : 'internal_error'
    const exit = e instanceof EngError ? e.exitCode : 1
    const message = e?.message ?? String(e)
    if (json)
      process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message, ...(e instanceof EngError && e.extra ? { extra: e.extra } : {}) } })}\n`)
    else process.stderr.write(`错误（${code}）：${message}\n`)
    if (!(e instanceof EngError) && process.env.ENG_DEBUG) process.stderr.write(`${e?.stack}\n`)
    return exit
  }
}

process.exitCode = await main()
