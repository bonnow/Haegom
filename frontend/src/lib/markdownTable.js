// ------------------------------------------
// 표: 비교하는 답을 표로 보여 준다 (2026-12-22)
//
//   | 항목 | 서울 | 퍼스 |
//   |------|------|------|
//   | 기온 | 6도  | 26도 |
//
//   머리 줄 바로 아래에 구분 줄(|---|---|)이 있어야 표로 본다 — 글 속에 | 가 하나 들어 있다고 표가 되면 안 된다.
//   칸 수가 맞지 않는 줄은 모자라면 빈칸으로 채우고 넘치면 버린다 (모델이 한 칸 빠뜨려도 화면이 무너지지 않게).
// ------------------------------------------
const MAX_COLUMNS = 8;
const MAX_ROWS = 40;
const SEPARATOR_CELL = /^:?-{1,}:?$/;

// 한 줄을 칸으로 나눈다. \| 는 글자 그대로의 | 다
function cells(line) {
  let text = String(line).trim();
  if (!text.includes('|')) return null;
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const out = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') {
      current += '|';
      i++;
    } else if (text[i] === '|') {
      out.push(current.trim());
      current = '';
    } else current += text[i];
  }
  out.push(current.trim());
  return out;
}

function separator(line) {
  const parts = cells(line);
  if (!parts || !parts.length || !parts.every((c) => SEPARATOR_CELL.test(c))) return null;
  return parts.map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
}

/** lines[start] 에서 표가 시작하면 { header, align, rows, next }, 아니면 null */
function tableAt(lines, start) {
  if (start + 1 >= lines.length) return null;
  const header = cells(lines[start]);
  const align = separator(lines[start + 1]);
  if (!header || !align || header.length < 2 || header.length !== align.length || header.length > MAX_COLUMNS) return null;
  if (separator(lines[start])) return null; // 머리 줄이 구분 줄이면 표가 아니다
  const rows = [];
  let i = start + 2;
  while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
    const row = cells(lines[i]);
    if (!row) break;
    if (rows.length < MAX_ROWS) rows.push(header.map((_, n) => row[n] || ''));
    i++;
  }
  return { header, align, rows, next: i };
}

export { tableAt, cells, MAX_COLUMNS, MAX_ROWS };
