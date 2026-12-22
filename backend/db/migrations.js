// ==========================================
// 스키마 마이그레이션 — 순서대로 한 번씩 적용 (schema_migrations 에 기록)
// 이미 적용된 항목은 절대 수정하지 말고, 바꿀 것이 있으면 새 항목을 뒤에 추가한다
// ==========================================
const MIGRATIONS = [
  {
    id: "001_core",
    sql: `
      -- 앱 메타 정보 (이전 기록, 정리 작업 결과 등)
      CREATE TABLE app_meta (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- 설정 문서: SSO, AI 모델, 연동, 위젯 기본 배치, 보관 정책 …
      CREATE TABLE app_documents (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        version integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by text
      );

      -- 로그인 세션 (서버 재시작·여러 대 운영에도 유지)
      CREATE TABLE user_sessions (
        sid text PRIMARY KEY,
        sess jsonb NOT NULL,
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);

      -- 사용자별 위젯 배치
      CREATE TABLE user_widget_layouts (
        user_id text PRIMARY KEY,
        layout jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      -- 커스텀 위젯 HTML (버전별)
      CREATE TABLE custom_widget_files (
        widget_type text NOT NULL,
        version integer NOT NULL,
        html text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (widget_type, version)
      );

      -- 모델 사용량 (일 × 모델 × 용도)
      CREATE TABLE llm_usage_daily (
        day date NOT NULL,
        model_id text NOT NULL,
        purpose text NOT NULL,
        requests integer NOT NULL DEFAULT 0,
        errors integer NOT NULL DEFAULT 0,
        prompt_tokens bigint NOT NULL DEFAULT 0,
        completion_tokens bigint NOT NULL DEFAULT 0,
        latency_ms_total bigint NOT NULL DEFAULT 0,
        fallbacks integer NOT NULL DEFAULT 0,
        cost_usd double precision NOT NULL DEFAULT 0,
        priced_requests integer NOT NULL DEFAULT 0,
        PRIMARY KEY (day, model_id, purpose)
      );

      -- 도구 실행 기록
      CREATE TABLE tool_activity (
        id bigserial PRIMARY KEY,
        at timestamptz NOT NULL DEFAULT now(),
        source text NOT NULL,
        conversation_id text,
        user_name text,
        user_display_name text,
        integration_id text,
        integration_name text,
        integration_type text,
        action text,
        action_label text,
        risk text,
        confirmed boolean,
        ok boolean NOT NULL,
        error text,
        latency_ms integer NOT NULL DEFAULT 0,
        arguments text
      );
      CREATE INDEX tool_activity_at_idx ON tool_activity (at DESC);
      CREATE INDEX tool_activity_integration_idx ON tool_activity (integration_id, at DESC);

      -- 대화
      CREATE TABLE conversations (
        id text PRIMARY KEY,
        user_id text NOT NULL,
        user_name text,
        source text NOT NULL,
        title text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'active',
        mode text NOT NULL DEFAULT 'native',
        pending jsonb,
        busy_until timestamptz,
        message_count integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        summary text,
        summarized_at timestamptz,
        embedding_model text,
        CONSTRAINT conversations_status_chk CHECK (status IN ('active', 'summarized')),
        CONSTRAINT conversations_source_chk CHECK (source IN ('portal', 'playground'))
      );
      CREATE INDEX conversations_user_idx ON conversations (user_id, source, updated_at DESC);
      CREATE INDEX conversations_retention_idx ON conversations (source, status, updated_at);

      CREATE TABLE conversation_messages (
        id bigserial PRIMARY KEY,
        conversation_id text NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        role text NOT NULL,
        content text NOT NULL DEFAULT '',
        tool_calls jsonb,
        tool_call_id text,
        tool_name text,
        is_error boolean NOT NULL DEFAULT false,
        provider_data jsonb,
        meta jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT conversation_messages_role_chk CHECK (role IN ('user', 'assistant', 'tool'))
      );
      CREATE INDEX conversation_messages_conversation_idx ON conversation_messages (conversation_id, id);
    `,
  },
  {
    id: "002_skills",
    sql: `
      -- Skill: 관리자가 만드는 업무 단위 (여러 도구를 묶은 순서 + 확인 지점)
      CREATE TABLE skills (
        id             text PRIMARY KEY,
        label          text NOT NULL,
        icon           text NOT NULL DEFAULT '',
        description    text NOT NULL DEFAULT '',
        integrations   text[] NOT NULL DEFAULT '{}',
        allowed_groups text[] NOT NULL DEFAULT '{}',
        source         text NOT NULL DEFAULT 'custom',
        forked_from    text,
        builtin_rev    integer NOT NULL DEFAULT 0,
        status         text NOT NULL DEFAULT 'draft',
        version        integer NOT NULL DEFAULT 1,
        definition     jsonb NOT NULL,
        created_by     text,
        updated_by     text,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT skills_status_chk CHECK (status IN ('draft', 'published', 'disabled')),
        CONSTRAINT skills_source_chk CHECK (source IN ('builtin', 'custom', 'forked'))
      );
      CREATE INDEX skills_status_idx ON skills (status);

      -- 발행된 버전 (롤백용)
      CREATE TABLE skill_versions (
        skill_id     text NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
        version      integer NOT NULL,
        definition   jsonb NOT NULL,
        label        text NOT NULL DEFAULT '',
        published_at timestamptz NOT NULL DEFAULT now(),
        published_by text,
        PRIMARY KEY (skill_id, version)
      );

      -- Skill 실행 (확인 대기 상태가 서버 재시작에도 살아남게)
      CREATE TABLE skill_runs (
        id              text PRIMARY KEY,
        skill_id        text NOT NULL,
        skill_label     text NOT NULL DEFAULT '',
        version         integer NOT NULL DEFAULT 1,
        user_id         text,
        user_name       text,
        conversation_id text,
        source          text NOT NULL DEFAULT 'portal',
        status          text NOT NULL DEFAULT 'running',
        current_step    text,
        inputs          jsonb NOT NULL DEFAULT '{}'::jsonb,
        state           jsonb NOT NULL DEFAULT '{}'::jsonb,
        step_log        jsonb NOT NULL DEFAULT '[]'::jsonb,
        error           text,
        started_at      timestamptz NOT NULL DEFAULT now(),
        finished_at     timestamptz,
        CONSTRAINT skill_runs_status_chk CHECK (status IN ('running', 'awaiting_confirm', 'done', 'declined', 'error'))
      );
      CREATE INDEX skill_runs_skill_idx ON skill_runs (skill_id, started_at DESC);
      CREATE INDEX skill_runs_conversation_idx ON skill_runs (conversation_id);

      -- 실행 기록에서 Skill 실행 단위로 묶어 보기
      ALTER TABLE tool_activity ADD COLUMN skill_id text;
      ALTER TABLE tool_activity ADD COLUMN skill_run_id text;
      CREATE INDEX tool_activity_skill_run_idx ON tool_activity (skill_run_id);
    `,
  },
  {
    id: "003_security",
    sql: `
      -- 데이터 암호화 키 (DEK) — KEK 로 감싼 상태로만 저장 (security/keyring.js)
      CREATE TABLE crypto_keys (
        id          text PRIMARY KEY,
        purpose     text NOT NULL,
        version     integer NOT NULL,
        wrapped_key text NOT NULL,
        kek_id      text NOT NULL,
        status      text NOT NULL DEFAULT 'active',
        created_at  timestamptz NOT NULL DEFAULT now(),
        retired_at  timestamptz,
        CONSTRAINT crypto_keys_purpose_chk CHECK (purpose IN ('data', 'index', 'integrity', 'session')),
        CONSTRAINT crypto_keys_status_chk CHECK (status IN ('active', 'retired')),
        UNIQUE (purpose, version)
      );
      CREATE UNIQUE INDEX crypto_keys_one_active ON crypto_keys (purpose) WHERE status = 'active';

      -- 보안 설정 문서 무결성 MAC (security/integrity.js)
      ALTER TABLE app_documents ADD COLUMN mac text;

      -- 감사 로그: 해시 체인(각 행이 앞 행의 MAC 을 포함) + 수정·삭제 금지 트리거
      CREATE TABLE security_audit_log (
        id        bigserial PRIMARY KEY,
        at        timestamptz NOT NULL DEFAULT now(),
        event     text NOT NULL,
        outcome   text NOT NULL DEFAULT 'ok',
        actor     text,
        ip        text,
        detail    text,
        node      text,
        prev_mac  text,
        mac       text NOT NULL
      );
      CREATE INDEX security_audit_log_at_idx ON security_audit_log (at DESC);
      CREATE INDEX security_audit_log_event_idx ON security_audit_log (event, at DESC);

      CREATE FUNCTION haegom_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP = 'DELETE' AND current_setting('haegom.audit_purge', true) = 'on' AND OLD.at < now() - interval '180 days' THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'security_audit_log is append-only';
      END
      $fn$;
      CREATE TRIGGER security_audit_log_immutable BEFORE UPDATE OR DELETE ON security_audit_log
        FOR EACH ROW EXECUTE FUNCTION haegom_audit_immutable();

      -- 서비스 토큰 (ServiceNow 등 서버 간 호출) — 토큰 원문은 저장하지 않고 HMAC 만
      CREATE TABLE api_tokens (
        id            text PRIMARY KEY,
        name          text NOT NULL,
        token_hash    text NOT NULL,
        scopes        text[] NOT NULL DEFAULT '{}',
        allowed_cidrs text[] NOT NULL DEFAULT '{}',
        created_by    text,
        created_at    timestamptz NOT NULL DEFAULT now(),
        expires_at    timestamptz,
        last_used_at  timestamptz,
        revoked_at    timestamptz,
        mac           text NOT NULL
      );

      -- 로그인 실패 횟수 (여러 서버가 공유 — 서버 수만큼 시도 횟수가 늘지 않게). key 는 HMAC(ip|username)
      CREATE TABLE auth_login_failures (
        key          text PRIMARY KEY,
        count        integer NOT NULL DEFAULT 0,
        locked_until timestamptz,
        updated_at   timestamptz NOT NULL DEFAULT now()
      );

      -- 티켓 어시스턴트 벡터 (이전: 서버 로컬 LanceDB 파일 → 서버마다 달라지던 문제). 이중화 시 DB 복제로 함께 동기화
      CREATE TABLE vector_items (
        id              bigserial PRIMARY KEY,
        collection      text NOT NULL,
        text            text NOT NULL,
        metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
        embedding       real[] NOT NULL,
        embedding_model text,
        created_at      timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX vector_items_collection_idx ON vector_items (collection);
    `,
  },
  {
    id: "004_audit_purge_function",
    sql: `
      -- 앱 계정에 security_audit_log 의 DELETE 권한을 주지 않아도 보관 기간(최소 180일)이 지난 행만 지울 수 있게
      -- (deploy/postgres/roles.sql 의 최소 권한 구성에서 사용)
      CREATE FUNCTION haegom_purge_audit(keep_days integer) RETURNS bigint
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
      DECLARE removed bigint;
      BEGIN
        PERFORM set_config('haegom.audit_purge', 'on', true);
        DELETE FROM security_audit_log WHERE at < now() - make_interval(days => greatest(180, keep_days));
        GET DIAGNOSTICS removed = ROW_COUNT;
        PERFORM set_config('haegom.audit_purge', 'off', true);
        RETURN removed;
      END
      $fn$;
    `,
  },
  {
    id: "005_user_quick_links",
    sql: `
      -- 사용자가 직접 담아 둔 퀵 링크 + 관리자 링크 중 숨긴 것
      CREATE TABLE user_quick_links (
        user_id text PRIMARY KEY,
        links jsonb NOT NULL DEFAULT '[]'::jsonb,
        hidden jsonb NOT NULL DEFAULT '[]'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: "006_activity_identity",
    sql: `
      -- 이 호출을 누구의 권한으로 했는가 (service / impersonate / denied …) — docs/permissions.md
      ALTER TABLE tool_activity ADD COLUMN identity text;
    `,
  },
  {
    id: "007_turn_quality",
    sql: `
      -- 답 하나마다 한 줄: 내용 없는 품질 신호 + 좋아요/별로예요 (agent/quality.js)
      -- question · answer 는 본인이 "개선용으로 보내기" 를 고른 답에만 찬다
      CREATE TABLE turn_quality (
        id text PRIMARY KEY,
        at timestamptz NOT NULL DEFAULT now(),
        user_key text NOT NULL,
        user_name text,
        source text NOT NULL DEFAULT 'portal',
        model_name text,
        place text,
        seconds real NOT NULL DEFAULT 0,
        tool_calls integer NOT NULL DEFAULT 0,
        tool_failures integer NOT NULL DEFAULT 0,
        guard text,
        handed_over boolean NOT NULL DEFAULT false,
        picked boolean NOT NULL DEFAULT false,
        corrections integer NOT NULL DEFAULT 0,
        empty boolean NOT NULL DEFAULT false,
        error text,
        rating smallint,
        reason text,
        shared boolean NOT NULL DEFAULT false,
        question text,
        answer text,
        rated_at timestamptz
      );
      CREATE INDEX turn_quality_at_idx ON turn_quality (at);
      CREATE INDEX turn_quality_user_idx ON turn_quality (user_key, at);
    `,
  },
];

module.exports = { MIGRATIONS };
