-- =====================================================================
-- 첫 시작(마이그레이션 적용) 후 한 번 실행 — 앱 계정의 권한을 더 좁힌다
--   psql -d haegom -f harden-after-migration.sql   (haegom_owner 또는 슈퍼유저)
-- =====================================================================
-- 감사 로그: 추가·조회만. 삭제는 보관 기간이 지난 행만 haegom_purge_audit() 함수로
REVOKE UPDATE, DELETE, TRUNCATE ON security_audit_log FROM haegom_app;
-- 키 테이블: 교체(상태 변경)는 가능, 삭제 불가
REVOKE DELETE, TRUNCATE ON crypto_keys FROM haegom_app;
-- 마이그레이션 기록은 읽기만
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM haegom_app;
-- 모든 테이블 TRUNCATE 금지
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM haegom_app', t.tablename);
  END LOOP;
END $$;
