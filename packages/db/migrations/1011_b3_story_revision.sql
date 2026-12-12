-- B3-07: a previously reviewed text is not proof of a particular revision.
-- Seed existing profiles individually, including unconfirmed drafts. The trigger
-- also supplies the token on INSERT, regardless of any caller-supplied value.
ALTER TABLE company_profile ADD COLUMN story_revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE company_profile ALTER COLUMN story_revision DROP DEFAULT;

CREATE FUNCTION b3_stamp_story_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.story_revision := gen_random_uuid();
  ELSIF ROW(NEW.story, NEW.story_confirmed_by, NEW.story_confirmed_at)
        IS DISTINCT FROM ROW(OLD.story, OLD.story_confirmed_by, OLD.story_confirmed_at) THEN
    NEW.story_revision := gen_random_uuid();
  ELSE
    NEW.story_revision := OLD.story_revision;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER company_profile_story_revision
  BEFORE INSERT OR UPDATE ON company_profile
  FOR EACH ROW EXECUTE FUNCTION b3_stamp_story_revision();

COMMENT ON COLUMN company_profile.story_revision IS 'B3-07 故事正文或确认记录每次变更时由数据库重新生成。未确认的草稿也有版本；与其他档案字段无关。';
