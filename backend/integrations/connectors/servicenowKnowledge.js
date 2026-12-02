// ==========================================
// ServiceNow — "예전에 이건 어떻게 풀었나" (과거 해결 사례 의미 검색)
//
//   다른 액션과 달리 ServiceNow API 를 부르지 않는다. Data Sync 가 미리 모아 둔
//   해결 완료 인시던트(골든 데이터)를 우리 벡터 색인에서 찾는다.
//   그래서 제목에 같은 단어가 없어도 "증상이 비슷한" 과거 사례가 걸린다.
//
//   ⚠️ close_notes 에는 내부 절차·계정명·담당자 이름이 섞여 있다.
//      누구에게 보여 줄지는 연결 설정(resolutionGroups)으로 정한다.
// ==========================================
const { ConnectorError, clip } = require("../http");
const cards = require("./servicenowCards");
const { limitArg } = require("./common");
const vectors = require("../../db/vectors");
const gateway = require("../../llm/gateway");

const COLLECTION = "servicenow.tickets";

/** 골든 데이터 한 줄을 사람이 읽는 모양으로 (수집할 때의 형식을 되짚는다) */
function parseRow(text) {
  const out = {};
  for (const line of String(text || "").split("\n")) {
    const i = line.indexOf(":");
    if (i === -1) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === "number") out.number = value;
    else if (key === "title") out.title = value;
    else if (key === "description") out.symptom = value;
    else if (key === "resolution") out.resolution = value;
    else if (key === "category") out.category = value;
  }
  return out;
}

module.exports = function buildKnowledgeActions(h) {
  const { findTicket, recordUrl, NUMBER_PARAM } = h;

  /**
   * 과거 해결 내용을 볼 수 있는 사람인가.
   *   · resolutionGroups 가 있으면 그 그룹만
   *   · 없으면 "본인 것만" 설정을 따른다 — 켜져 있으면 일반 사원용 연결로 보고 막는다
   */
  function allowed(ctx) {
    const groups = String(ctx.config.resolutionGroups || "")
      .split(/[,\n;]+/)
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean);
    if (groups.length) {
      const mine = ((ctx.user && ctx.user.groups) || []).map((g) => String(g).toLowerCase());
      return groups.some((g) => mine.includes(g));
    }
    return ctx.config.restrictToRequester === false;
  }

  function refuse() {
    throw new ConnectorError(
      "Past resolution notes are limited to the IT team on this connection. " +
        "An administrator can widen it in Integrations › ServiceNow › “Who may see past resolutions”."
    );
  }

  async function similarResolved(ctx, args) {
    if (!allowed(ctx)) refuse();

    // 질의문: 티켓 번호를 주면 그 티켓의 내용으로, 아니면 준 문장으로
    let query = String(args.text || "").trim();
    let source = null;
    if (args.number) {
      const ticket = await findTicket(ctx, args.number, "number,short_description,description,category,sys_id");
      source = { number: ticket.number, title: ticket.short_description, url: recordUrl(ctx, ticket.table, ticket.sys_id) };
      query = [ticket.short_description, ticket.description].filter(Boolean).join("\n");
    }
    if (!query) throw new ConnectorError("Give a ticket number, or describe the problem to look for.");

    let vector;
    try {
      vector = await gateway.embedText(clip(query, 4000));
    } catch (err) {
      throw new ConnectorError(
        `Similar-case search needs an embedding model, and none answered (${err.message}). ` +
          "An administrator can set one in AI Models › Embeddings."
      );
    }
    if (!vector) throw new ConnectorError("No embedding model is set up, so past cases cannot be searched by meaning.");

    const limit = limitArg(args.limit, 5, 10);
    let hits;
    try {
      hits = await vectors.search(COLLECTION, vector, limit + (source ? 1 : 0));
    } catch (err) {
      throw new ConnectorError(`Could not search past cases: ${err.message}`);
    }
    if (!hits.length) {
      return {
        count: 0,
        cases: [],
        note: "No past resolved incidents have been collected yet. An administrator runs this in Integrations › ServiceNow › Data Sync.",
      };
    }

    const cases = [];
    for (const hit of hits) {
      const row = parseRow(hit.text);
      if (source && row.number === source.number) continue; // 자기 자신은 빼고
      if (!row.resolution) continue;
      cases.push({
        number: row.number || null,
        title: row.title || null,
        category: row.category || null,
        symptom: clip(row.symptom, 400) || null,
        resolution: clip(row.resolution, 1200),
        // 얼마나 비슷한지 사람이 판단할 수 있게 같이 준다 — 유사하다고 같은 원인은 아니다
        similarity: Math.round(Number(hit.score || 0) * 100) / 100,
      });
      if (cases.length >= limit) break;
    }

    return {
      askedAbout: source,
      count: cases.length,
      cases,
      note:
        "These are what people actually wrote when they closed similar incidents. " +
        "Say which ticket each suggestion came from, and don't present them as certain — a similar-looking problem can have a different cause.",
    };
  }

  return [
    {
      name: "similar_resolved",
      label: "How similar tickets were solved",
      risk: "read",
      internalKnowledge: true,
      description:
        "Find past resolved incidents with a similar problem and show what actually fixed them. " +
        "Use it when someone asks how to resolve a ticket, or what to try for a problem. " +
        "Searches by meaning, so it finds cases that use different words.",
      parameters: {
        type: "object",
        properties: {
          number: { ...NUMBER_PARAM, description: "A ticket number to find similar past cases for, e.g. INC0010035" },
          text: { type: "string", description: "Or describe the problem instead of giving a number" },
          limit: { type: "integer", description: "How many past cases (1-10, default 5)" },
        },
      },
      cards: cards.listCards("cases", cards.resolvedCaseCard),
      followUps: cards.FOLLOW_UPS.resolvedCases,
      run: similarResolved,
    },
  ];
};
