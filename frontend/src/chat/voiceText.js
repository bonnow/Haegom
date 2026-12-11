// ==========================================
// 음성 — 글을 다루는 부분 (마이크 · 스피커 없이 점검할 수 있게 따로 뗐다)
//   findWake   들은 말에서 "해곰아" 같은 부름을 찾고, 그 뒤에 한 말을 돌려준다
//   speakable  답을 소리 내어 읽기 좋게 다듬는다 (기호 · 주소 · 표를 걷어 낸다)
//   yesNo      확인을 기다릴 때 "네 / 아니요" 를 알아듣는다
// ==========================================

// 음성 인식이 "해곰" 을 자주 이렇게 받아 적는다
const HAEGOM_SOUNDS = ['해곰', '해 곰', '해공', '혜곰', '해골', '해금', '해고마', '해고미'];
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 부르는 이름으로 들릴 수 있는 말들 */
export function wakeSounds(name) {
  const clean = String(name || '').trim() || '해곰';
  return clean === '해곰' ? HAEGOM_SOUNDS : [clean, clean.split('').join(' ')];
}

/**
 * 들은 말에서 부름을 찾는다.
 * @returns {{ found: boolean, rest: string }} rest: 부른 뒤에 이어서 한 말 ("해곰아 내일 일정 알려 줘" → "내일 일정 알려 줘")
 */
export function findWake(transcript, name) {
  const text = String(transcript || '').replace(/\s+/g, ' ').trim();
  if (!text) return { found: false, rest: '' };
  const pattern = new RegExp(`(?:^|[\\s,.!?])(?:${wakeSounds(name).map(escapeRegExp).join('|')})\\s?(?:아|야|이야|님|씨)?(?=$|[\\s,.!?~])[\\s,.!?~]*`);
  const match = pattern.exec(text);
  if (!match) return { found: false, rest: '' };
  return { found: true, rest: text.slice(match.index + match[0].length).trim() };
}

const MAX_SPOKEN = 500;

/** 답을 소리 내어 읽을 글로 — 화면용 기호는 빼고, 너무 길면 앞부분만 */
export function speakable(text) {
  let out = String(text || '');
  out = out.replace(/```[\s\S]*?```/g, ' 코드는 화면에서 봐 주세요. ');
  out = out.replace(/^\s*\|.*\|\s*$/gm, ' '); // 표
  out = out.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'); // 링크는 글자만
  out = out.replace(/https?:\/\/\S+/g, ' 링크 ');
  out = out.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  out = out.replace(/^\s*[-*•]\s+/gm, '');
  out = out.replace(/[*_`~>#]/g, '');
  out = out.replace(/\s*\n+\s*/g, '. ').replace(/\s+/g, ' ').replace(/(\.\s*){2,}/g, '. ').trim();
  if (out.length <= MAX_SPOKEN) return out;
  const cut = out.slice(0, MAX_SPOKEN);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('요 '), cut.lastIndexOf('다 '));
  return `${cut.slice(0, end > 200 ? end + 1 : MAX_SPOKEN).trim()} 나머지는 화면에서 봐 주세요.`;
}

const YES = ['네', '예', '응', '어', '그래', '좋아', '좋아요', '맞아', '맞아요', '해', '해줘', '해주세요', '보내', '보내줘', '보내주세요', '진행해', '진행해줘', '실행해', '실행해줘', '저장해', '저장해줘', '등록해', '등록해줘', '넣어줘', '빼줘', '오케이', 'ok', '확인'];
const NO = ['아니', '아니요', '아니야', '아뇨', '안돼', '안해', '하지마', '하지마요', '취소', '취소해', '취소해줘', '그만', '그만해', '됐어', '보내지마', '멈춰', '노'];

/**
 * 확인을 기다릴 때 들은 말이 승인인지 거절인지.
 * 잘못 알아들어 엉뚱한 것을 실행하지 않게, 짧고 분명한 말만 받는다 (그 밖은 null — 다시 묻는다).
 */
export function yesNo(transcript) {
  const said = String(transcript || '').toLowerCase().replace(/[\s,.!?~]/g, '');
  if (!said || said.length > 8) return null;
  if (NO.some((word) => said === word || said === `${word}요`)) return 'no';
  if (YES.some((word) => said === word || said === `${word}요` || said === `네${word}` || said === `응${word}`)) return 'yes';
  return null;
}
