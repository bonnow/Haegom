-- =====================================================================
-- Haegom PostgreSQL 최소 권한 구성
--   haegom_owner : 테이블 소유자. 스키마 변경(마이그레이션)에만 사용 — 앱 서버 평소 운영에는 쓰지 않음
--   haegom_app   : 앱 서버가 평소 쓰는 계정. 데이터 읽기/쓰기만 (DDL·TRUNCATE·트리거 해제·감사 로그 수정 불가)
--
-- 실행 (슈퍼유저):  psql -v owner_password="'...'" -v app_password="'...'" -f roles.sql
-- 앱 서버 .env:
--   DATABASE_URL=postgresql://haegom_app@db1.corp.local:5432/haegom
--   DATABASE_PASSWORD_FILE=/etc/haegom/secrets/db_app_password
--   DATABASE_MIGRATION_USER=haegom_owner
--   DATABASE_MIGRATION_PASSWORD_FILE=/etc/haegom/secrets/db_owner_password
-- 가능하면 비밀번호 대신 클라이언트 인증서(pg_hba: cert / clientcert=verify-full)를 쓰세요.
-- =====================================================================
CREATE ROLE haegom_owner LOGIN PASSWORD :owner_password;
CREATE ROLE haegom_app LOGIN PASSWORD :app_password;
CREATE DATABASE haegom OWNER haegom_owner;

\connect haegom

-- 다른 계정이 public 스키마에 객체를 만들지 못하게
REVOKE ALL ON DATABASE haegom FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE haegom TO haegom_app;
GRANT USAGE ON SCHEMA public TO haegom_app;

-- haegom_owner 가 앞으로 만드는 테이블 = 앱 계정은 DML 만
ALTER DEFAULT PRIVILEGES FOR ROLE haegom_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO haegom_app;
ALTER DEFAULT PRIVILEGES FOR ROLE haegom_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO haegom_app;
ALTER DEFAULT PRIVILEGES FOR ROLE haegom_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO haegom_app;

-- pgvector 가 서버에 설치돼 있으면 (슈퍼유저 권한 필요) — 없으면 이 줄은 건너뛰어도 Haegom 은 동작
-- CREATE EXTENSION IF NOT EXISTS vector;
