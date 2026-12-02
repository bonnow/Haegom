// ==========================================
// 대화 요약 (보관 기간이 지난 대화의 원문을 지우기 전에)
//   - "답변" 용도 모델로 3~6줄 요약 (대화에 쓰인 언어 그대로)
//   - pgvector 가 있고 임베딩 모델이 지정돼 있으면 요약 임베딩도 만든다 (나중에 "예전 대화 찾기"에 사용)
//   - 모델이 실패하면 호출한 쪽이 extractiveSummary 로 대신할 수 있다
// ==========================================
const db = require("../db");
const gateway = require("../llm/gateway");
const registry = require("../llm/registry");
const fc = require("../security/fieldCrypto");

const MAX_TRANSCRIPT_CHARS = 12000;

async function loadTranscript(conversationId) {
  const { rows: convRows } = await db.query("SELECT id, title FROM conversations WHERE id = $1", [conversationId]);
  if (convRows.length) convRows[0].title = fc.openTextSafe("conversations.title", convRows[0].title, "");
  if (!convRows.length) return null;
  const { rows } = await db.query(
    `SELECT role, content, meta FROM conversation_messages
     WHERE conversation_id = $1 AND (role = 'user' OR (role = 'assistant' AND tool_calls IS NULL AND content <> ''))
     ORDER BY id`,
    [conversationId]
  );
  // 암호화된 컬럼 복호화 (security/catalog.js)
  for (const r of rows) {
    r.content = fc.openTextSafe("conversation_messages.content", r.content, "");
    r.meta = fc.openJsonSafe("conversation_messages.meta", r.meta);
  }
  const lines = rows.map((r) => {
    if (r.role === "user") return `Employee: ${r.content}`;
    const steps = ((r.meta && r.meta.steps) || []).filter((s) => s.ok).map((s) => `${s.integration}: ${s.label}`);
    return `Assistant${steps.length ? ` (used ${steps.join(", ")})` : ""}: ${r.content}`;
  });
  // 너무 길면 앞부분 일부 + 뒷부분 위주로
  let text = lines.join("\n");
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    const head = text.slice(0, 3000);
    const tail = text.slice(-(MAX_TRANSCRIPT_CHARS - 3000));
    text = `${head}\n…\n${tail}`;
  }
  return { conversation: convRows[0], rows, text };
}

function extractiveSummary(transcript) {
  const firstUser = transcript.rows.find((r) => r.role === "user");
  const lastReply = [...transcript.rows].reverse().find((r) => r.role === "assistant");
  const clip = (s, n) => {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
  return [`- Asked: ${clip(firstUser && firstUser.content, 300)}`, lastReply ? `- Last answer: ${clip(lastReply.content, 400)}` : null].filter(Boolean).join("\n");
}

async function embedSummary(summary) {
  if (!db.status().hasVector) return { embedding: null, embeddingModel: null };
  const modelId = registry.readRegistry().routes.embedding.modelId;
  if (!modelId) return { embedding: null, embeddingModel: null };
  try {
    const vector = await gateway.embedText(summary);
    return Array.isArray(vector) && vector.length ? { embedding: vector, embeddingModel: modelId } : { embedding: null, embeddingModel: null };
  } catch (err) {
    console.warn("[Haegom][retention] 요약 임베딩 실패 (요약만 저장):", err.message);
    return { embedding: null, embeddingModel: null };
  }
}

/**
 * @returns {Promise<{ summary, method: 'model'|'extractive', embedding, embeddingModel } | null>}
 */
async function summarizeConversation(conversationId, { allowExtractive = false } = {}) {
  const transcript = await loadTranscript(conversationId);
  if (!transcript) return null;
  if (!transcript.rows.length) return { summary: "", method: "empty", embedding: null, embeddingModel: null };

  let summary = "";
  let method = "model";
  try {
    const result = await gateway.generate({
      purpose: "chat",
      system:
        "You write short records of past conversations between an employee and Haegom, the company's AI assistant. " +
        "Write 3 to 6 bullet points in the same language the conversation used. Include what the person wanted, what was found or done " +
        "(ticket or issue numbers, systems used), anything left unresolved, and preferences the person stated. Never invent details. Output only the bullets.",
      prompt: `Conversation title: ${transcript.conversation.title || "(none)"}\n\n${transcript.text}`,
      options: { temperature: 0.2, maxTokens: 500 },
    });
    summary = String(result.text || "").trim().slice(0, 2000);
  } catch (err) {
    if (!allowExtractive) throw err;
  }
  if (!summary) {
    if (!allowExtractive) throw new Error("The model returned an empty summary");
    summary = extractiveSummary(transcript);
    method = "extractive";
  }
  const { embedding, embeddingModel } = await embedSummary(summary);
  return { summary, method, embedding, embeddingModel };
}

module.exports = { summarizeConversation, extractiveSummary, loadTranscript };
