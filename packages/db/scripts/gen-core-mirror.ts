// 从 @platform/core 生成 0007_core_mirror.sql：权限矩阵、角色、信任等级、数据级别、语言、自主度与常设授权期限的库内镜像（R-038、R-062、R-090）。
// 用法（在项目根目录）：node packages/db/scripts/gen-core-mirror.ts > packages/db/migrations/0007_core_mirror.sql
// 镜像与 core 是否一致由 packages/db/tests/core-alignment.test.ts 逐项核对。迁移一旦应用到真实库就不能再改：
// core 以后变了，用本脚本的输出写一份新的迁移（CREATE OR REPLACE FUNCTION），不要改 0007。
import {
  ACTION_AUTONOMY,
  ADMIN_LOCALES,
  DATA_LEVELS,
  GRANT_MAX_DAYS,
  PERMISSION_MATRIX,
  PERMISSIONS,
  ROLES,
  SITE_LOCALES,
  STAFF_ROLES,
  TRUST_LEVELS,
  TRUST_REQUIREMENTS,
} from '../../core/src/index.ts'

const lit = (s: string): string => `'${s.replaceAll("'", "''")}'`
const arr = (xs: readonly string[]): string => `ARRAY[${xs.map(lit).join(', ')}]::text[]`
const values = (rows: readonly (readonly string[])[]): string => rows.map((r) => `    (${r.join(', ')})`).join(',\n')

const listFn = (name: string, xs: readonly string[], comment: string): string =>
  `-- ${comment}\nCREATE FUNCTION ${name}() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$\n  SELECT ${arr(xs)}\n$$;\n`

const lookupFn = (name: string, argName: string, retType: string, rows: readonly (readonly string[])[], comment: string): string =>
  `-- ${comment}\nCREATE FUNCTION ${name}(${argName} text) RETURNS ${retType} LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$\n  SELECT v.val FROM (VALUES\n${values(rows)}\n  ) AS v(k, val) WHERE v.k = ${argName}\n$$;\n`

const permRows = PERMISSIONS.map((p) => [lit(p), `${lit(JSON.stringify(PERMISSION_MATRIX[p].marks))}::jsonb`])
const trustRows = Object.entries(TRUST_REQUIREMENTS).map(([cap, level]) => [lit(cap), lit(level)])
const autonomyRows = Object.entries(ACTION_AUTONOMY).map(([action, cfg]) => [lit(action), lit(cfg.max)])
const grantRows = Object.entries(GRANT_MAX_DAYS).map(([action, days]) => [lit(action), `${Number(days)}::integer`])

const sql = `-- 0007 · @platform/core 的库内镜像（R-038、R-062、R-090）。由 packages/db/scripts/gen-core-mirror.ts 生成，不要手改。
-- 与 core 是否一致由 packages/db/tests/core-alignment.test.ts 逐项核对；core 变了就生成一份新的迁移（CREATE OR REPLACE），不改本文件。
-- 成员相关函数用 plpgsql 与 to_jsonb / to_regclass：单段测试里 membership.status（0110）、role_grant（0110）、tenant.trust_level（0130）可能还不存在，
-- 0960 换成直接引用（R-038）。全部是 SECURITY INVOKER：行级安全照常生效，看不到的行就判不通过。

${listFn('app_roles', ROLES, '商户成员的六个角色（authz.ts ROLES）')}
${listFn('app_staff_roles', STAFF_ROLES, '平台员工角色（authz.ts STAFF_ROLES）')}
${listFn('app_trust_levels', TRUST_LEVELS, '信任等级（authz.ts TRUST_LEVELS），按从低到高排列')}
${listFn('app_data_levels', DATA_LEVELS, '数据级别（data-level.ts DATA_LEVELS）')}
${listFn('app_site_locales', SITE_LOCALES, '买家站点可选语言（locale.ts SITE_LOCALES）；各段的语言校验统一调它')}
${listFn('app_admin_locales', ADMIN_LOCALES, '后台语言（locale.ts ADMIN_LOCALES）')}
${lookupFn('app_permission_marks', 'perm', 'jsonb', permRows, '权限矩阵一行：六个角色各自的 W / R / G / -（authz.ts PERMISSION_MATRIX）；不认识的权限返回 NULL')}
${lookupFn('app_trust_requirement', 'capability', 'text', trustRows, '高风险能力要求的最低信任等级（authz.ts TRUST_REQUIREMENTS）；没登记的能力返回 NULL，调用方按拒绝处理')}
${lookupFn('app_action_autonomy_max', 'action', 'text', autonomyRows, '动作最多能调到的自主度（authz.ts ACTION_AUTONOMY 的 max）；不认识的动作返回 NULL')}
${lookupFn('app_grant_max_days', 'action', 'integer', grantRows, '常设授权的最长有效天数（authz.ts GRANT_MAX_DAYS，R-090）；不能签常设授权的动作返回 NULL')}
-- 租户的信任等级是否达到 level（R-062）；看不到租户、等级未知或单段测试里还没有 trust_level 列（按 T0 计）时按规则比较，不认识的 level 一律不通过
CREATE FUNCTION app_trust_at_least(tenant uuid, level text) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  t jsonb;
  have integer;
  need integer;
BEGIN
  need := array_position(app_trust_levels(), level);
  IF need IS NULL THEN RETURN false; END IF;
  SELECT to_jsonb(x) INTO t FROM tenant x WHERE x.id = tenant;
  IF t IS NULL THEN RETURN false; END IF;
  have := array_position(app_trust_levels(), coalesce(t->>'trust_level', 'T0'));
  RETURN have IS NOT NULL AND have >= need;
END
$$;

-- 某人在某租户的角色：只认 ACTIVE 成员（单段测试里还没有 status 列时视为 ACTIVE）；不是成员或已停用返回 NULL
CREATE FUNCTION app_member_role(tenant uuid, usr uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  m jsonb;
BEGIN
  IF tenant IS NULL OR usr IS NULL THEN RETURN NULL; END IF;
  SELECT to_jsonb(x) INTO m FROM membership x WHERE x.tenant_id = tenant AND x.user_id = usr;
  IF m IS NULL OR coalesce(m->>'status', 'ACTIVE') <> 'ACTIVE' THEN RETURN NULL; END IF;
  RETURN m->>'role';
END
$$;

-- 当前会话的成员（app_user_id()）在某租户能否行使某项权限，逐格镜像 authz.ts 的 accessOf / can：
-- W 可写；R 只在 mode = read 时通过；G 要有本人 membership 上未撤销的 role_grant（有就等同 W）；- 与不认识的权限一律不通过
CREATE FUNCTION app_member_can(tenant uuid, perm text, mode text DEFAULT 'write') RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := app_user_id();
  r text;
  mark text;
  granted boolean := false;
BEGIN
  IF mode IS NULL OR mode NOT IN ('read', 'write') THEN
    RAISE EXCEPTION 'app_member_can: mode 只能是 read 或 write，收到 %', mode USING ERRCODE = '22023';
  END IF;
  r := app_member_role(tenant, uid);
  IF r IS NULL THEN RETURN false; END IF;
  mark := app_permission_marks(perm)->>r;
  IF mark = 'W' THEN RETURN true; END IF;
  IF mark = 'R' THEN RETURN mode = 'read'; END IF;
  IF mark = 'G' THEN
    IF to_regclass('public.role_grant') IS NULL THEN RETURN false; END IF;
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM role_grant g JOIN membership m ON m.id = g.membership_id
                            WHERE g.tenant_id = $1 AND m.tenant_id = $1 AND m.user_id = $2
                              AND g.permission = $3 AND g.revoked_at IS NULL)'
      INTO granted USING tenant, uid, perm;
    RETURN coalesce(granted, false);
  END IF;
  RETURN false;
END
$$;

-- 程序会话（R-035 第 2 条）：app_user、没有 app.user_id、发起方是 SYSTEM 或 BUYER，且不是商户后台进程的登录身份
CREATE FUNCTION app_is_program_session() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_user = 'app_user'
     AND app_user_id() IS NULL
     AND coalesce(current_setting('app.initiator', true), '') IN ('SYSTEM', 'BUYER')
     AND session_user <> 'app_login_admin'
$$;

REVOKE ALL ON FUNCTION app_roles(), app_staff_roles(), app_trust_levels(), app_data_levels(), app_site_locales(), app_admin_locales(),
  app_permission_marks(text), app_trust_requirement(text), app_action_autonomy_max(text), app_grant_max_days(text),
  app_trust_at_least(uuid, text), app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_is_program_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_roles(), app_staff_roles(), app_trust_levels(), app_data_levels(), app_site_locales(), app_admin_locales(),
  app_permission_marks(text), app_trust_requirement(text), app_action_autonomy_max(text), app_grant_max_days(text)
  TO app_user, app_public, app_platform;
GRANT EXECUTE ON FUNCTION app_trust_at_least(uuid, text), app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_is_program_session()
  TO app_user, app_platform;
`

process.stdout.write(sql)
