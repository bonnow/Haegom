// ==========================================
// ServiceNow 골든 데이터(해결된 인시던트) → 벡터 저장소 수동 동기화 스크립트
//   node syncGoldenData.js
// ServiceNow 연결정보: 관리자 > Integrations 의 ServiceNow 연결 (PostgreSQL 에 암호화 저장)
// 벡터: PostgreSQL vector_items (collection servicenow.tickets) — 서버의 Data Sync 와 같은 곳
// ==========================================
require("dotenv").config();
require("./security/tls").applyGlobalDefaults();
const db = require("./db");
const documents = require("./db/documents");
const keyring = require("./security/keyring");
const vectors = require("./db/vectors");
const llm = require("./llm/gateway.js");
const outboundContext = require("./security/outboundContext");
const { callJson, basicAuth, trimBase } = require("./integrations/http");
const { getServiceNowCredentials } = require("./integrations/store");
const goldenScore = require("./integrations/goldenScore");

const COLLECTION = "servicenow.tickets";

async function main() {
  await db.init({ migrateSchema: false });
  await keyring.init(db, { allowGenerate: false });
  await documents.load();
  const config = getServiceNowCredentials();
  if (!config.snInstance) throw new Error("ServiceNow 연결이 없습니다. 관리자 > Integrations 에서 먼저 추가해 주세요.");

  // 점수 기준은 서버 화면(Integrations › ServiceNow › Score board)에서 정한 것을 그대로 쓴다
  const settings = goldenScore.normalize(documents.get(goldenScore.DOC_KEY, {}));
  console.log(`🚀 [1단계] ${config.snInstance} 에서 골든 데이터셋 추출 (최대 ${settings.limit}건, 기준점 ${settings.threshold}점)...`);

  const incidents = [];
  for (let offset = 0; offset < settings.limit; offset += 200) {
    const { data } = await outboundContext.run({ tls: config.tls }, () =>
      callJson(`${trimBase(config.snInstance)}/api/now/table/incident`, {
        headers: { Authorization: basicAuth(config.snUsername, config.snPassword) },
        query: {
          sysparm_query: "stateIN6,7^close_notesISNOTEMPTY^ORDERBYDESCsys_updated_on",
          sysparm_limit: Math.min(200, settings.limit - offset),
          sysparm_offset: offset,
          sysparm_fields: "sys_id,number,short_description,description,close_notes,category,subcategory,sys_updated_on,closed_at",
        },
        timeoutMs: 60000,
        label: config.name || "ServiceNow",
      })
    );
    const rows = (data && data.result) || [];
    incidents.push(...rows);
    if (rows.length < 200) break;
  }
  console.log(`✅ ${incidents.length}건을 가져왔습니다. 점수를 매깁니다...`);

  // 기준점을 넘긴 것만 벡터로 만든다 — 버릴 것에 임베딩 모델을 쓰지 않는다
  const graded = goldenScore.grade(incidents, settings);
  const keepers = graded.scored.filter((s) => s.kept);
  const s = graded.summary;
  console.log(`📊 ${s.kept}건이 기준점 ${s.threshold}점을 넘었습니다 (평균 ${s.scores.avg}점, 기준 미달 ${s.dropped.belowThreshold}건, 중복 ${s.dropped.duplicate}건)`);

  const items = [];
  for (let i = 0; i < keepers.length; i++) {
    const inc = keepers[i].record;
    const text = `Number: ${inc.number}\nCategory: ${inc.category} / Subcategory: ${inc.subcategory}\nTitle: ${inc.short_description}\nDescription: ${inc.description}\nResolution: ${String(inc.close_notes || "").trim()}`;
    process.stdout.write(`⏳ [${i + 1}/${keepers.length}] ${inc.number} (${keepers[i].result.score}점)\r`);
    try {
      const vector = await llm.embedText(text);
      if (vector) items.push({ vector, text, metadata: { number: inc.number, table: "incident", sys_id: inc.sys_id, updatedAt: inc.sys_updated_on, score: keepers[i].result.score } });
    } catch (err) {
      console.error(`\n❌ 임베딩 실패 (${inc.number}): ${err.message}`);
    }
  }
  await vectors.replaceCollection(COLLECTION, items);
  console.log(`\n🎉 [완료] ${items.length}개 저장`);
}

main()
  .catch((err) => {
    console.error("🚨", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    documents.stop();
    keyring.stop();
    await db.close().catch(() => {});
  });
