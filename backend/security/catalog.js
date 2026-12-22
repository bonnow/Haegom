// ==========================================
// 암호화 대상 컬럼 목록
//   class
//     credential  비밀번호·토큰·키           → 항상 암호화 (끌 수 없음)
//     pii         이름·이메일·사용자 식별자·로그인 세션 → 항상 암호화 (끌 수 없음)
//     content     대화 내용·도구 인자 등 개인정보가 섞일 수 있는 본문 → 기본 켜짐, 관리자가 선택
//     operational 운영 기록 (오류 메시지 등)   → 기본 꺼짐, 관리자가 선택
//   kind: text | json (jsonb 컬럼은 암호문을 JSON 문자열로 저장)
//   binding: 행 기본키를 AAD 에 묶어 다른 행으로 옮겨 붙이지 못하게 (세션 등)
//   hash: 값 대신 검색용 HMAC(blind index)을 저장 — 조회 조건에 쓰는 사용자 ID
// 새 컬럼을 추가하면 이 목록에 넣고, 읽기/쓰기 코드에서 fieldCrypto.seal/open 을 거치게 한다.
// ==========================================

const COLUMNS = [
  // ---------- 로그인 · 사용자 식별 ----------
  {
    id: "user_sessions.sess",
    table: "user_sessions",
    column: "sess",
    pk: "sid",
    kind: "json",
    class: "pii",
    binding: true,
    label: "로그인 세션",
    description: "로그인한 사람: 이름, 이메일, 그룹, SSO 토큰. 암호화하고 세션 ID 에 묶어서, 복사한 행을 다시 쓸 수 없어요.",
  },
  {
    id: "conversations.user_id",
    table: "conversations",
    column: "user_id",
    pk: "id",
    kind: "text",
    class: "pii",
    hash: true,
    label: "대화 주인",
    description: "키를 쓴 해시로 저장해서, 누구인지 저장하지 않고도 로그인한 사람의 대화를 찾을 수 있어요.",
  },
  {
    id: "user_widget_layouts.user_id",
    table: "user_widget_layouts",
    column: "user_id",
    pk: "user_id",
    kind: "text",
    class: "pii",
    hash: true,
    label: "위젯 배치 주인",
    description: "사람 ID 의 키를 쓴 해시.",
  },
  {
    id: "user_quick_links.user_id",
    table: "user_quick_links",
    column: "user_id",
    pk: "user_id",
    kind: "text",
    class: "pii",
    hash: true,
    label: "바로 가기 주인",
    description: "사람 ID 의 키를 쓴 해시.",
  },
  {
    id: "skill_runs.user_id",
    table: "skill_runs",
    column: "user_id",
    pk: "id",
    kind: "text",
    class: "pii",
    hash: true,
    label: "플로우 실행 주인",
    description: "사람 ID 의 키를 쓴 해시.",
  },
  { id: "conversations.user_name", table: "conversations", column: "user_name", pk: "id", kind: "text", class: "pii", label: "대화 사용자 이름", description: "그 사람의 로그인 이름." },
  { id: "tool_activity.user_name", table: "tool_activity", column: "user_name", pk: "id", kind: "text", class: "pii", label: "동작 활동 사용자 이름", description: "동작을 실행한 사람." },
  { id: "tool_activity.user_display_name", table: "tool_activity", column: "user_display_name", pk: "id", kind: "text", class: "pii", label: "동작 활동 표시 이름", description: "동작을 실행한 사람의 표시 이름." },
  { id: "turn_quality.user_name", table: "turn_quality", column: "user_name", pk: "id", kind: "text", class: "pii", label: "사용 현황의 사람 이름", description: "답을 받은 사람." },
  { id: "skill_runs.user_name", table: "skill_runs", column: "user_name", pk: "id", kind: "text", class: "pii", label: "플로우 실행 표시 이름", description: "플로우를 실행한 사람의 표시 이름." },
  { id: "api_tokens.created_by", table: "api_tokens", column: "created_by", pk: "id", kind: "text", class: "pii", label: "서비스 토큰을 만든 사람", description: "토큰을 발급한 사람." },
  { id: "security_audit_log.actor", table: "security_audit_log", column: "actor", pk: "id", kind: "text", class: "pii", immutable: true, label: "감사 기록의 행위자", description: "누가 했는지." },
  { id: "security_audit_log.ip", table: "security_audit_log", column: "ip", pk: "id", kind: "text", class: "pii", immutable: true, label: "감사 기록의 IP 주소", description: "요청이 온 곳." },

  // ---------- 본문 (개인정보가 섞일 수 있음) ----------
  { id: "conversations.title", table: "conversations", column: "title", pk: "id", kind: "text", class: "content", label: "대화 제목", description: "첫 질문. 대화 기록에서 제목으로 써요." },
  { id: "conversations.summary", table: "conversations", column: "summary", pk: "id", kind: "text", class: "content", label: "대화 요약", description: "보관 기간이 지난 뒤 남는 것." },
  { id: "conversations.pending", table: "conversations", column: "pending", pk: "id", kind: "json", class: "content", label: "확인 대기 중인 값", description: "해곰이 사람의 승인을 기다리는 값." },
  { id: "conversation_messages.content", table: "conversation_messages", column: "content", pk: "id", kind: "text", class: "content", label: "대화 메시지", description: "사람들이 물은 것과 해곰이 답한 것. 동작 결과 포함." },
  { id: "conversation_messages.tool_calls", table: "conversation_messages", column: "tool_calls", pk: "id", kind: "json", class: "content", label: "동작 호출 값", description: "모델이 동작에 넘긴 값 (티켓 내용, 이름 등)." },
  { id: "conversation_messages.provider_data", table: "conversation_messages", column: "provider_data", pk: "id", kind: "json", class: "content", label: "모델 제공 업체 데이터", description: "대화를 이어 가려고 보관하는 제공 업체별 데이터." },
  { id: "tool_activity.arguments", table: "tool_activity", column: "arguments", pk: "id", kind: "text", class: "content", label: "동작 활동 값", description: "각 동작 호출 값의 앞부분." },
  { id: "turn_quality.reason", table: "turn_quality", column: "reason", pk: "id", kind: "text", class: "content", label: "별로예요의 까닭", description: "답이 별로였을 때 본인이 적은 한 줄." },
  { id: "turn_quality.question", table: "turn_quality", column: "question", pk: "id", kind: "text", class: "content", label: "개선용으로 보낸 질문", description: "본인이 개선용으로 보내기로 한 질문." },
  { id: "turn_quality.answer", table: "turn_quality", column: "answer", pk: "id", kind: "text", class: "content", label: "개선용으로 보낸 답", description: "본인이 개선용으로 보내기로 한 답." },
  { id: "skill_runs.inputs", table: "skill_runs", column: "inputs", pk: "id", kind: "json", class: "content", label: "플로우 입력", description: "플로우를 실행할 때 사람이 입력한 것." },
  { id: "skill_runs.state", table: "skill_runs", column: "state", pk: "id", kind: "json", class: "content", label: "플로우 실행 상태", description: "플로우가 확인을 기다리는 동안의 중간 값." },
  { id: "user_quick_links.links", table: "user_quick_links", column: "links", pk: "user_id", kind: "json", class: "content", label: "개인 바로 가기", description: "사람들이 홈 화면에 저장한 바로 가기." },
  { id: "vector_items.text", table: "vector_items", column: "text", pk: "id", kind: "text", class: "content", label: "티켓 제안용 지식 자료", description: "티켓 도우미를 위해 ServiceNow 에서 동기화한 해결된 티켓과 필드 값." },
  { id: "security_audit_log.detail", table: "security_audit_log", column: "detail", pk: "id", kind: "text", class: "content", mandatory: true, immutable: true, label: "감사 기록 상세", description: "무엇이 바뀌었는지." },

  // ---------- 운영 기록 ----------
  { id: "conversation_messages.meta", table: "conversation_messages", column: "meta", pk: "id", kind: "json", class: "operational", label: "메시지 단계 상세", description: "답변마다 어떤 동작이 실행됐는지 (이름, 시간)." },
  { id: "tool_activity.error", table: "tool_activity", column: "error", pk: "id", kind: "text", class: "operational", label: "동작 오류 메시지", description: "연결한 시스템이 돌려준 오류 글." },
  { id: "turn_quality.error", table: "turn_quality", column: "error", pk: "id", kind: "text", class: "operational", label: "답하지 못한 까닭", description: "답을 만들다 난 오류 메시지의 앞부분." },
  { id: "skill_runs.step_log", table: "skill_runs", column: "step_log", pk: "id", kind: "json", class: "operational", label: "플로우 단계 기록", description: "어떤 단계가 순서대로 실행됐는지." },
  { id: "skill_runs.error", table: "skill_runs", column: "error", pk: "id", kind: "text", class: "operational", label: "플로우 오류", description: "플로우가 실패했을 때의 오류 글." },
];

const CLASSES = {
  credential: { label: "인증 정보", mandatory: true, defaultOn: true },
  pii: { label: "개인 정보", mandatory: true, defaultOn: true },
  content: { label: "개인 정보가 들어갈 수 있는 내용", mandatory: false, defaultOn: true },
  operational: { label: "운영 기록", mandatory: false, defaultOn: false },
};

// 설정 문서 안의 필드 (시크릿은 lib/secrets.js 가 항상 암호화)
const DOCUMENT_FIELDS = [
  { id: "auth.localAdmins.email", class: "pii", label: "관리자 계정 이메일", description: "로그인 설정 안에 저장돼요." },
  { id: "auth.localAdmins.mfa", class: "credential", label: "관리자 계정 2단계 인증 비밀 값", description: "TOTP 시드." },
  { id: "secret", class: "credential", label: "연결 비밀 값", description: "AI 모델, 연결, SSO 의 API 키, 비밀번호, 클라이언트 비밀 값, TLS 클라이언트 키." },
];

const byId = new Map(COLUMNS.map((c) => [c.id, c]));

function isMandatory(column) {
  return Boolean(column.mandatory || CLASSES[column.class].mandatory || column.hash);
}

module.exports = { COLUMNS, CLASSES, DOCUMENT_FIELDS, byId, isMandatory };
