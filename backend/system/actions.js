// ==========================================
// System 화면의 버튼들 — 세 등급으로 나뉜다
//
//   1) in-process  이 프로세스 안에서 끝난다. 권한도, 감독자도 필요 없다.
//                  설정 다시 읽기, 예약 작업 다시 걸기, 도구 색인 다시 만들기 등.
//                  "끄고 켜 보라" 로 해결되는 일의 대부분은 사실 여기에 속한다.
//   2) self        이 앱 서버를 재시작한다. 스스로 되살릴 수는 없으므로,
//                  systemd 나 docker 의 재시작 정책이 있을 때만 버튼이 열린다.
//   3) unit        PostgreSQL·모델 서버·프록시처럼 다른 프로세스. 감독자(supervisor)가 한다.
//
//   버튼이 없을 때 아무 말 없이 사라지게 두지 않는다 — 왜 못 하는지를 화면에 적는다.
// ==========================================
const db = require("../db");
const documents = require("../db/documents");
const keyring = require("../security/keyring");
const preflight = require("../security/preflight");
const scheduler = require("../skills/scheduler");
const skillStore = require("../skills/store");
const toolSelector = require("../agent/toolSelector");
const supervisor = require("./supervisor");

class ActionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------
// 1등급 — 프로세스 안에서 끝나는 일
// ------------------------------------------
const IN_PROCESS = [
  {
    id: "settings.reload",
    label: "설정 다시 읽기",
    description:
      "PostgreSQL 에서 모든 설정(연결, 모델, 플로우, 정책)을 다시 읽어요. 다른 앱 서버가 무언가를 바꿨거나 데이터베이스를 직접 고친 뒤에 쓰세요.",
    async run() {
      await documents.load();
      await skillStore.load();
      scheduler.refresh();
      return "Settings, flows and schedules were re-read from the database.";
    },
  },
  {
    id: "scheduler.refresh",
    label: "일정 다시 적용",
    description: "돌고 있는 예약 작업을 지우고 게시된 플로우로 다시 만들어요. 예약 플로우가 실행되지 않았을 때 쓰세요.",
    run() {
      scheduler.refresh();
      const n = scheduler.scheduledFlows().length;
      return `${n} scheduled flow${n === 1 ? "" : "s"} re-armed.`;
    },
  },
  {
    id: "tools.reindex",
    label: "도구 색인 다시 만들기",
    description:
      "해곰이 도구를 고를 때 쓰는 검색 색인을 버려요. 다음 질문 때 다시 만들어져요. 임베딩 모델을 바꾼 뒤에 쓰세요.",
    run() {
      toolSelector.resetIndex();
      return "The index was cleared — it will be rebuilt on the next question.";
    },
  },
  {
    id: "keys.reload",
    label: "암호화 키 다시 읽기",
    description: "데이터베이스에서 키 구조를 다시 불러와요. 다른 서버에서 키를 교체한 뒤에 쓰세요.",
    async run() {
      await keyring.reload(db);
      const k = keyring.status();
      if (!k.ready) throw new ActionError("키는 읽었지만 키 구조가 아직 준비되지 않았어요. KEK 를 확인해 주세요.", 500);
      return "Encryption keys were re-read.";
    },
  },
  {
    id: "preflight.run",
    label: "보안 점검 실행",
    description: "해곰이 시작할 때 하는 점검을 똑같이 하고 결과를 알려 줘요. 아무것도 바꾸지 않아요.",
    run() {
      const result = preflight.last();
      const critical = (result.findings || []).filter((f) => f.severity === "critical").length;
      const warning = (result.findings || []).filter((f) => f.severity === "warning").length;
      return critical || warning
        ? `${critical} to fix, ${warning} to look at — see Security for the list.`
        : "Nothing to fix.";
    },
  },
];

// ------------------------------------------
// 2등급 — 이 앱 서버 자신
// ------------------------------------------
const SELF = {
  id: "app.restart",
  label: "앱 서버 다시 시작",
  description:
    "이 서버를 깔끔하게 멈추고(하던 일을 마치고) 프로세스 관리자가 다시 시작하게 해요. 메모리에 있던 대화는 사라지고, 저장된 것은 그대로예요. 몇 초 걸려요.",
  danger: true,
  confirm: "This stops Haegom for a few seconds. Everyone using it will need to send their message again. Restart now?",
};

// ------------------------------------------
// 목록 만들기
// ------------------------------------------
function catalogue() {
  const managed = supervisor.managed();
  return [
    ...IN_PROCESS.map((a) => ({
      id: a.id,
      tier: "inprocess",
      label: a.label,
      description: a.description,
      danger: false,
      confirm: null,
      available: true,
      why: null,
    })),
    {
      ...SELF,
      tier: "self",
      available: Boolean(managed),
      why: managed
        ? null
        : "Nothing would bring this server back after it stops — it was started by hand. Run it under systemd or Docker first.",
    },
  ];
}

// ------------------------------------------
// 실행
// ------------------------------------------
async function run(id, { actor, beforeRestart }) {
  const action = IN_PROCESS.find((a) => a.id === id);
  if (action) {
    const message = await action.run();
    return { id, message, restarting: false };
  }
  if (id === SELF.id) {
    if (!supervisor.managed()) {
      throw new ActionError(
        "이 서버는 손으로 시작해서, 멈추면 해곰이 내려간 채로 남아요. systemd 나 Docker 로 실행하거나, 다른 것이 다시 시작해 준다면 HAEGOM_SELF_RESTART=1 을 설정하세요.",
        409
      );
    }
    // 기록을 먼저 남기고 나서 종료 타이머를 건다
    if (beforeRestart) await beforeRestart();
    supervisor.restartSelf();
    return { id, message: "지금 멈춰요. 프로세스 관리자가 몇 초 뒤에 해곰을 다시 시작해요.", restarting: true };
  }
  throw new ActionError(`"${id}" 은(는) 이 화면에서 할 수 없어요.`, 404);
}

/** 감독자가 관리하는 프로세스 하나를 시작·중지·재시작 */
async function runUnit(op, unit, { actor }) {
  if (!supervisor.socketPresent()) {
    throw new ActionError("이 서버 옆에 관리 프로세스가 없어서 해곰이 다른 서비스를 시작하거나 멈출 수 없어요.", 409);
  }
  const reply = await supervisor.act(op, unit, actor);
  return { unit, op, message: reply.message || `${unit}: ${op} done.`, state: reply.state || null };
}

module.exports = { catalogue, run, runUnit, ActionError, SELF_ID: SELF.id };
