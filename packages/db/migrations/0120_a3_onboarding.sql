-- =====================================================================
-- 0120_a3_onboarding.sql · A3 自助开通向导
-- 模块卡“数据”：onboarding_session（步骤状态、所选行业包、目标市场、语言）、onboarding_event。
-- 方案 §6“废弃 onboarding_project、checklist_item、time_entry：顾问交付用，改为 onboarding_session”。
--
--   * onboarding_session  一个租户一份向导进度，存在服务端：换设备、关掉再开都能接着做，每步可以回退（A3-02）。
--   * onboarding_event    向导里发生的事，只增不改：漏斗指标（A3-14）从它算；24 小时、72 小时的提醒各只能记一次（A3-12）。
--   * 三张顾问交付用的旧表本轮不删（方案 J4：先加新结构，再迁数据，最后删旧结构），只在注释和登记簿里标明。
--
-- 向导的十一步（A3-01），current_step、completed_steps、onboarding_event.step 都用这组取值：
--   INDUSTRY 选行业与业务类型 → MARKETS 选目标市场与语言 → MATERIALS 上传资料或导入已有内容 → LAYOUT_PARSE 免费的版面解析
--   → ESTIMATE_TOPUP 看预估并充值 → FACTS 抽取并逐条确认事实 → STYLE 选风格 → PREVIEW 生成并预览
--   → NOTIFICATIONS 设通知 → PUBLISH 发布 → FOLLOW_UP 后续任务
-- =====================================================================

CREATE TABLE onboarding_session (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,   -- 一个租户一份
  status                text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  current_step          text NOT NULL DEFAULT 'INDUSTRY'
                        CHECK (current_step IN ('INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS',
                                                'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP')),
  completed_steps       text[] NOT NULL DEFAULT '{}'
                        CHECK (completed_steps <@ ARRAY['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS',
                                                        'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP']::text[]),
  step_data             jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(step_data) = 'object'),   -- 每一步填到一半的内容，键是步骤代码
  industry_pack         text,                                                           -- 所选行业包的代码
  industry_pack_version text,
  target_markets        text[] NOT NULL DEFAULT '{}'                                    -- 目标市场：ISO 国家代码
                        CHECK (array_position(target_markets, NULL) IS NULL AND array_to_string(target_markets, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
  site_locales          text[] NOT NULL DEFAULT '{}'                                    -- 站点语言，取值与 packages/core 的 SITE_LOCALES 一致
                        CHECK (site_locales <@ ARRAY['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko']::text[]),
  started_by            uuid REFERENCES user_account(id),
  started_at            timestamptz NOT NULL DEFAULT now(),
  last_activity_at      timestamptz NOT NULL DEFAULT now(),                             -- 流失挽回从这里起算（A3-12）
  completed_at          timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT onboarding_session_completed_shape CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  CONSTRAINT onboarding_session_pack_with_version CHECK ((industry_pack IS NULL) = (industry_pack_version IS NULL))
);
CREATE TRIGGER onboarding_session_touch_updated_at BEFORE UPDATE ON onboarding_session
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
-- 流失挽回的扫描：还没做完的向导，按最近活动时间找
CREATE INDEX onboarding_session_stalled ON onboarding_session (last_activity_at) WHERE status = 'IN_PROGRESS';

COMMENT ON TABLE onboarding_session IS 'A3 自助开通向导的进度（A3-02 断点续做）：走到哪一步、做完了哪些步、所选行业包、目标市场、语言、每步填到一半的内容。一个租户一份';
COMMENT ON COLUMN onboarding_session.step_data IS '每一步的草稿，键是步骤代码。不放个人数据和文件正文，只放选项与引用的编号';
COMMENT ON COLUMN onboarding_session.industry_pack IS '向导里选的行业包；确认后由应用写回 tenant.industry_pack';

SELECT app_secure_tenant_table('onboarding_session', 'SELECT, INSERT, UPDATE');

CREATE TABLE onboarding_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),            -- 只增不改的表：不随租户级联删除，清理走保留期任务
  session_id  uuid NOT NULL,
  event       text NOT NULL CHECK (event IN ('STEP_ENTERED', 'STEP_COMPLETED', 'STEP_REOPENED', 'FIRST_PREVIEW', 'FIRST_PUBLISH',
                                             'REMINDER_24H', 'REMINDER_72H', 'WIZARD_COMPLETED')),
  step        text CHECK (step IN ('INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS',
                                   'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP')),
  actor_id    uuid REFERENCES user_account(id),               -- 谁做的；系统记的事件（提醒、首次预览）为空
  payload     jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, session_id) REFERENCES onboarding_session (tenant_id, id),
  CONSTRAINT onboarding_event_step_events_have_step
    CHECK ((event IN ('STEP_ENTERED', 'STEP_COMPLETED', 'STEP_REOPENED')) = (step IS NOT NULL))
);
-- 这几类事件一份向导只记一次：重放不会多记；“24 小时、72 小时各提醒一次，之后不再打扰”由它保证
CREATE UNIQUE INDEX onboarding_event_once ON onboarding_event (session_id, event)
  WHERE event IN ('FIRST_PREVIEW', 'FIRST_PUBLISH', 'REMINDER_24H', 'REMINDER_72H', 'WIZARD_COMPLETED');
CREATE INDEX onboarding_event_timeline ON onboarding_event (tenant_id, session_id, created_at);
CREATE INDEX onboarding_event_funnel ON onboarding_event (event, step, created_at);

COMMENT ON TABLE onboarding_event IS 'A3-14 向导事件，只增不改：每步的进入与完成（漏斗与耗时）、首次预览、首次发布、A3-12 的两次流失提醒。清理依据：created_at';

SELECT app_secure_tenant_table('onboarding_event', 'SELECT, INSERT');
SELECT app_make_append_only('onboarding_event');

-- ---------- 废弃的三张表：不删，只标明 ----------
COMMENT ON TABLE onboarding_project IS 'A3（废弃）顾问交付工作台的项目。V4.4 改为商户自助开通，由 onboarding_session 取代；本轮不删，不要再写入';
COMMENT ON TABLE checklist_item IS 'A3（废弃）顾问交付清单项，随 onboarding_project 一起废弃；本轮不删，不要再写入';
COMMENT ON TABLE time_entry IS 'A3（废弃）顾问交付工时，随 onboarding_project 一起废弃；本轮不删，不要再写入';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('onboarding_session', 'TENANT', 'A3', false, false, '向导进度，一个租户一份'),
  ('onboarding_event', 'TENANT', 'A3', true, false, '向导事件，只增不改；首次预览、首次发布、两次提醒各只记一次');
UPDATE table_registry SET note = '方案 §6：废弃，由 onboarding_session 取代（0120）；本轮不删，不要再写入' WHERE table_name = 'onboarding_project';
UPDATE table_registry SET note = '方案 §6：废弃，随 onboarding_project（0120）；本轮不删，不要再写入' WHERE table_name = 'checklist_item';
UPDATE table_registry SET note = '方案 §6：废弃，随 onboarding_project（0120）；本轮不删，不要再写入' WHERE table_name = 'time_entry';
