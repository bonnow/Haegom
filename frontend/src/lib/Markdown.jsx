// ==========================================
// 어시스턴트 답변용 작은 Markdown 렌더러 (HTML 을 직접 넣지 않고 React 요소로만 만든다)
// 지원: 문단, 줄바꿈, - / * / 1. 목록(들여쓴 하위 목록 포함), ### 제목, **굵게**, `코드`, [링크](https://…), 맨 URL
// ==========================================

import { listItem, collectItems, nestItems } from './markdownList';
import { tableAt } from './markdownTable';

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|\[\d{1,2}\](?!\()|https?:\/\/[^\s)<>"'`]+)/g;

function safeHref(url) {
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

// 출처 번호 [1] — 답변 아래 출처 목록의 같은 번호로 이어진다 (목록에 없는 번호는 글자 그대로 둔다)
let citeSources = null;

function renderInline(text, keyPrefix) {
  const parts = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith("**")) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`")) {
      parts.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (/^\[\d{1,2}\]$/.test(token)) {
      const n = Number(token.slice(1, -1));
      const source = citeSources && citeSources.find((item) => item.n === n);
      parts.push(
        source ? (
          <a key={key} className="md-cite" href={source.url} target="_blank" rel="noopener noreferrer" title={`${source.title} — ${source.site}`} aria-label={`출처 ${n}: ${source.title}`}>
            {n}
          </a>
        ) : (
          token
        )
      );
    } else if (token.startsWith("[")) {
      const [, label, url] = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const href = safeHref(url);
      parts.push(
        href ? (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        ) : (
          label
        )
      );
    } else {
      // 문장 끝 마침표·쉼표는 링크에서 뺀다
      const trimmed = token.replace(/[.,;:!?\]}]+$/, "");
      parts.push(
        <a key={key} href={trimmed} target="_blank" rel="noopener noreferrer">
          {trimmed}
        </a>
      );
      if (trimmed.length < token.length) parts.push(token.slice(trimmed.length));
    }
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function withBreaks(lines, keyPrefix) {
  return lines.flatMap((line, i) => (i === 0 ? renderInline(line, `${keyPrefix}-${i}`) : [<br key={`${keyPrefix}-br-${i}`} />, ...renderInline(line, `${keyPrefix}-${i}`)]));
}

function renderNodes(nodes, keyPrefix) {
  const blocks = [];
  let i = 0;
  while (i < nodes.length) {
    const ordered = nodes[i].ordered;
    const run = [];
    while (i < nodes.length && nodes[i].ordered === ordered) {
      run.push(nodes[i]);
      i++;
    }
    const key = `${keyPrefix}-l${blocks.length}`;
    const children = run.map((node, n) => (
      <li key={`${key}-${n}`}>
        {withBreaks(node.lines, `${key}-${n}`)}
        {node.children.length > 0 ? renderNodes(node.children, `${key}-${n}`) : null}
      </li>
    ));
    blocks.push(
      ordered ? (
        <ol key={key}>{children}</ol>
      ) : (
        <ul key={key}>{children}</ul>
      )
    );
  }
  return blocks;
}

export default function Markdown({ text, className, sources }) {
  // 렌더링은 한 번에 끝나므로(동기), 이 답변의 출처를 잠깐 걸어 두고 끝나면 내린다
  citeSources = Array.isArray(sources) && sources.length ? sources : null;
  try {
    return renderMarkdown(text, className);
  } finally {
    citeSources = null;
  }
}

function renderMarkdown(text, className) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let seq = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (listItem(line)) {
      const { items, next } = collectItems(lines, i);
      i = next;
      blocks.push(...renderNodes(nestItems(items), `b${seq++}`));
      continue;
    }
    // 표 — 비교하는 답 (lib/markdownTable.js). 좁은 화면에서는 표만 옆으로 민다
    const table = tableAt(lines, i);
    if (table) {
      const key = `b${seq++}`;
      i = table.next;
      blocks.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {table.header.map((cell, c) => (
                  <th key={c} style={{ textAlign: table.align[c] }}>
                    {renderInline(cell, `${key}-h${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={{ textAlign: table.align[c] }}>
                      {renderInline(cell, `${key}-r${r}c${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      const key = `b${seq++}`;
      blocks.push(
        <p key={key} className="md-heading">
          {renderInline(heading[1], key)}
        </p>
      );
      i++;
      continue;
    }
    const paragraph = [];
    while (i < lines.length && lines[i].trim() && !listItem(lines[i]) && !/^#{1,6}\s+/.test(lines[i]) && !(paragraph.length && tableAt(lines, i))) {
      paragraph.push(lines[i]);
      i++;
    }
    const key = `b${seq++}`;
    blocks.push(<p key={key}>{withBreaks(paragraph, key)}</p>);
  }
  return <div className={className ? `md ${className}` : "md"}>{blocks}</div>;
}
