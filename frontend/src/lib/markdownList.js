// ------------------------------------------
// 목록: 들여쓰기 깊이를 그대로 중첩으로 만든다
//
//   예전에는 앞 공백을 무시하고 `- ` 만 보고 잘라서,
//     - MacBook Air
//       - 자산 태그: P1000666
//   이 둘이 형제 항목으로 납작해졌다 (화면에서 제목과 세부값이 같은 줄에 나열됨).
// ------------------------------------------
const BULLET_RE = /^(\s*)[-*•]\s+(.*)$/;
const NUMBER_RE = /^(\s*)\d+[.)]\s+(.*)$/;
const MAX_DEPTH = 4;

function listItem(line) {
  const bullet = line.match(BULLET_RE);
  if (bullet) return { indent: bullet[1].replace(/\t/g, '  ').length, ordered: false, text: bullet[2] };
  const numbered = line.match(NUMBER_RE);
  if (numbered) return { indent: numbered[1].replace(/\t/g, '  ').length, ordered: true, text: numbered[2] };
  return null;
}

// 한 덩어리의 목록 줄을 모은다 (항목 + 항목에 딸린 들여쓴 이어지는 줄)
function collectItems(lines, start) {
  const items = [];
  let i = start;
  while (i < lines.length) {
    const item = listItem(lines[i]);
    if (item) {
      items.push({ ...item, lines: [item.text], children: [] });
      i++;
      continue;
    }
    if (items.length && lines[i].trim() && /^\s{2,}\S/.test(lines[i])) {
      items[items.length - 1].lines.push(lines[i].trim());
      i++;
      continue;
    }
    break;
  }
  return { items, next: i };
}

// 들여쓰기 → 부모·자식 관계
function nestItems(items) {
  const root = [];
  const stack = [{ indent: -1, children: root }];
  for (const item of items) {
    while (stack.length > 1 && item.indent <= stack[stack.length - 1].indent) stack.pop();
    if (stack.length > MAX_DEPTH) {
      // 너무 깊으면 그 자리에서 멈춘다 (모델이 이상하게 들여써도 화면이 무너지지 않게)
      stack[stack.length - 1].children.push(item);
      continue;
    }
    stack[stack.length - 1].children.push(item);
    stack.push(item);
  }
  return root;
}

export { MAX_DEPTH, listItem, collectItems, nestItems };
