// ==========================================
// 티켓 어시스턴트 벡터 저장소 (PostgreSQL vector_items)
//   이전에는 서버 로컬 디스크의 LanceDB 파일(data/haegom-vectors)에 있어서 서버를 2대로 늘리면
//   각 서버의 검색 결과가 달라지고, 한 대가 죽으면 데이터도 사라졌다 → DB 로 옮겨 복제·백업에 포함
//   - pgvector 가 있으면 DB 에서 코사인 거리로 정렬
//   - 없으면 컬렉션 행을 읽어 서버에서 계산 (수천 건 규모까지 충분)
//   - text 는 암호화 정책(vector_items.text)을 따른다 (해결된 티켓 본문에 개인정보가 섞일 수 있음)
// ==========================================
const db = require("./index");
const fc = require("../security/fieldCrypto");

const COLUMN = "vector_items.text";
const MAX_JS_ROWS = 20000;

function toVectorLiteral(vector) {
  return `[${vector.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`;
}

/** 컬렉션을 통째로 교체 (한 트랜잭션 — 동기화 중에도 검색은 이전 데이터로 동작) */
async function replaceCollection(collection, items, { embeddingModel = null } = {}) {
  const hasVector = db.status().hasVector;
  await db.tx(async (client) => {
    await client.query("DELETE FROM vector_items WHERE collection = $1", [collection]);
    for (let i = 0; i < items.length; i += 100) {
      const chunk = items.slice(i, i + 100);
      const values = [];
      const rows = chunk.map((item, j) => {
        const base = j * 5;
        values.push(collection, fc.sealText(COLUMN, item.text), JSON.stringify(item.metadata || {}), item.vector, embeddingModel);
        return `($${base + 1}, $${base + 2}, $${base + 3}::jsonb, $${base + 4}::real[], $${base + 5})`;
      });
      await client.query(`INSERT INTO vector_items (collection, text, metadata, embedding, embedding_model) VALUES ${rows.join(", ")}`, values);
    }
    if (hasVector) {
      await client.query("UPDATE vector_items SET embedding_vec = embedding::vector WHERE collection = $1", [collection]);
    }
  });
  return items.length;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * 가까운 항목 검색
 * @returns [{ text, metadata, score }]
 */
async function search(collection, vector, limit = 10) {
  if (!Array.isArray(vector) || !vector.length) return [];
  let rows;
  if (db.status().hasVector) {
    ({ rows } = await db.query(
      `SELECT text, metadata, 1 - (embedding_vec <=> $2::vector) AS score
       FROM vector_items
       WHERE collection = $1 AND embedding_vec IS NOT NULL AND vector_dims(embedding_vec) = $3
       ORDER BY embedding_vec <=> $2::vector
       LIMIT $4`,
      [collection, toVectorLiteral(vector), vector.length, limit]
    ));
  } else {
    const { rows: all } = await db.query("SELECT text, metadata, embedding FROM vector_items WHERE collection = $1 LIMIT $2", [collection, MAX_JS_ROWS]);
    rows = all
      .filter((r) => r.embedding && r.embedding.length === vector.length)
      .map((r) => ({ text: r.text, metadata: r.metadata, score: cosine(vector, r.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
  return rows.map((r) => ({ text: fc.openTextSafe(COLUMN, r.text, ""), metadata: r.metadata || {}, score: Number(r.score) }));
}

async function count(collection) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM vector_items WHERE collection = $1", [collection]);
  return rows[0].n;
}

module.exports = { replaceCollection, search, count };
