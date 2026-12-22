// 목록 중첩 점검:  npm run md:check
//   답변 화면이 하위 항목을 형제로 납작하게 만드는 버그가 다시 나지 않게.
import { listItem, collectItems, nestItems } from './markdownList.js';
import { tableAt } from './markdownTable.js';

let pass = 0;
const fails = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r === true) { pass += 1; return; }
    fails.push(`${name} — ${r || 'false'}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

function parse(text) {
  const lines = text.split('\n');
  return nestItems(collectItems(lines, 0).items);
}
const shape = (nodes) => nodes.map((n) => ({ t: n.lines.join(' / '), c: shape(n.children) }));

check('하위 항목은 자식으로 들어간다', () => {
  const tree = parse('- MacBook Air\n  - Asset tag: P1000666\n  - Serial: VNU-432');
  return (tree.length === 1 && tree[0].children.length === 2) || JSON.stringify(shape(tree));
});
check('같은 깊이는 형제로 남는다', () => {
  const tree = parse('- one\n- two\n- three');
  return (tree.length === 3 && tree.every((n) => n.children.length === 0)) || JSON.stringify(shape(tree));
});
check('3단계까지 내려간다', () => {
  const tree = parse('- a\n  - b\n    - c');
  return (tree[0].children[0].children[0].lines[0] === 'c') || JSON.stringify(shape(tree));
});
check('되돌아 나오면 다시 형제가 된다', () => {
  const tree = parse('- a\n  - a1\n- b');
  return (tree.length === 2 && tree[0].children.length === 1 && tree[1].children.length === 0) || JSON.stringify(shape(tree));
});
check('번호 목록도 중첩된다', () => {
  const tree = parse('1. first\n   1. inner\n2. second');
  return (tree.length === 2 && tree[0].ordered === true && tree[0].children.length === 1) || JSON.stringify(shape(tree));
});
check('항목에 딸린 이어지는 줄은 그 항목에 붙는다', () => {
  const tree = parse('- title\n  continued here');
  return (tree.length === 1 && tree[0].lines.length === 2 && tree[0].children.length === 0) || JSON.stringify(shape(tree));
});
check('말이 안 되게 깊어도 무너지지 않는다', () => {
  const tree = parse('- a\n      - b\n            - c\n                  - d\n                        - e');
  return Array.isArray(tree) && tree.length === 1;
});
check('목록이 아닌 줄에서 멈춘다', () => {
  const lines = '- a\n- b\n\nplain paragraph'.split('\n');
  const { items, next } = collectItems(lines, 0);
  return (items.length === 2 && next === 2) || `items ${items.length} next ${next}`;
});
check('탭 들여쓰기도 중첩으로 본다', () => {
  const tree = parse('- a\n\t- b');
  return (tree.length === 1 && tree[0].children.length === 1) || JSON.stringify(shape(tree));
});
check('불릿 기호가 섞여도 같은 목록이다', () => {
  const tree = parse('- a\n* b\n• c');
  return tree.length === 3 || JSON.stringify(shape(tree));
});
check('목록이 아닌 줄은 항목이 아니다', () => (listItem('글자만') === null ? true : 'matched'));
check('-- 처럼 생긴 줄은 항목이 아니다', () => (listItem('--- separator') === null ? true : 'matched'));

// ---------- 표 ----------
check('표: 머리 줄 · 구분 줄 · 내용 줄을 읽는다', () => {
  const t = tableAt(['| 항목 | 서울 | 퍼스 |', '|---|:-:|--:|', '| 기온 | 6도 [1] | 26도 |', '| 하늘 | 구름 많음 | 맑음 |', '', '다음 글'], 0);
  return (t && t.header.join(',') === '항목,서울,퍼스' && t.align.join(',') === 'left,center,right' && t.rows.length === 2 && t.rows[0][1] === '6도 [1]' && t.next === 4) || JSON.stringify(t);
});
check('표: 바깥쪽 | 가 없어도 된다', () => {
  const t = tableAt(['항목 | 서울', '--- | ---', '기온 | 6도'], 0);
  return (t && t.rows[0].join(',') === '기온,6도') || JSON.stringify(t);
});
check('표: 칸이 모자라면 빈칸으로, 넘치면 버린다', () => {
  const t = tableAt(['| a | b | c |', '|---|---|---|', '| 1 | 2 |', '| 1 | 2 | 3 | 4 |'], 0);
  return (t && t.rows[0].join(',') === '1,2,' && t.rows[1].join(',') === '1,2,3') || JSON.stringify(t);
});
check('표: 구분 줄이 없으면 표가 아니다 (글 속의 | 하나로 표가 되지 않는다)', () => (tableAt(['가격은 A | B 중에 고르세요', '다음 줄'], 0) === null ? true : 'matched'));
check('표: 쓰는 중이라 구분 줄이 아직 안 왔으면 표가 아니다', () => (tableAt(['| 항목 | 서울 |'], 0) === null ? true : 'matched'));
check('표: \\| 는 글자 그대로의 | 다', () => {
  const t = tableAt(['| 식 | 뜻 |', '|---|---|', '| a \\| b | 또는 |'], 0);
  return (t && t.rows[0][0] === 'a | b') || JSON.stringify(t);
});

console.log(`\n답변 목록 렌더링: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  for (const f of fails) console.error('  ✗', f);
  process.exitCode = 1;
}
