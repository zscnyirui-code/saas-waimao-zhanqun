-- B7-04：同一对原文、译文换了语言标签后，是一条不同的翻译记忆。
SET client_min_messages = notice;
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','tm-pair','Example Lighting','示例灯具','CN','lighting','1.0');
INSERT INTO user_account (id, email, display_name)
VALUES ('aaaaaaaa-1111-0000-0000-000000000001','owner@tm.example','示例商户');
INSERT INTO membership (tenant_id, user_id, role)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE
  segment_id uuid;
  first_confirmation timestamptz;
BEGIN
  INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
  VALUES (current_setting('app.tenant_id')::uuid, 'en', 'LED', 'zh-CN', 'LED', current_setting('app.user_id')::uuid)
  RETURNING id, confirmed_at INTO segment_id, first_confirmation;

  BEGIN
    UPDATE translation_memory SET source_locale = 'de' WHERE id = segment_id;
    RAISE EXCEPTION 'source language changed with stale confirmation' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE translation_memory SET target_locale = 'fr' WHERE id = segment_id;
    RAISE EXCEPTION 'target language changed with stale confirmation' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 重写相同语言标签不改变记忆；真正的更正连同会员的新确认一起入库。
  UPDATE translation_memory SET target_locale = 'zh-CN' WHERE id = segment_id;
  UPDATE translation_memory SET source_locale = 'de', target_locale = 'fr', confirmed_at = first_confirmation + interval '1 second'
  WHERE id = segment_id;
  IF NOT EXISTS (SELECT 1 FROM translation_memory WHERE id = segment_id AND source_locale = 'de'
                 AND target_locale = 'fr' AND source_text = 'LED' AND target_text = 'LED'
                 AND confirmed_at = first_confirmation + interval '1 second') THEN
    RAISE EXCEPTION 'confirmed language correction was not stored' USING ERRCODE='T0001';
  END IF;
  RAISE NOTICE 'ok 1: 改源语言或目标语言需要重新确认；不变的语言对不需要';
  RAISE NOTICE '全部测试通过';
END $$;
RESET ROLE;
