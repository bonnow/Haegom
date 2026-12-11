import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { findWake, speakable } from './voiceText';

// ==========================================
// 음성 — 말로 시키고 소리로 듣기 (2026-12-11)
//   · 마이크 단추: 누르고 한마디 → 그대로 보낸다
//   · 부르기: "해곰아" 하고 부르면 듣기 시작한다 (이 화면이 열려 있는 동안만, 마이크를 계속 켜 둔다)
//   · 소리로 답하기: 말로 물은 것에는 소리로도 답한다
//
//   음성 인식은 브라우저에 들어 있는 것을 쓴다 (Chrome · Edge · Safari). 말소리는 그 브라우저 회사의 서버로 간다 —
//   설정 화면에서 그렇다고 알린다. "이 PC 안에서" 알아듣는 방식은 다음에 붙인다 (설정에 자리만 있다).
//   설정은 기기마다 다르다 (사무실 PC 는 항상 듣고, 휴대폰은 단추만) — 그래서 서버가 아니라 이 브라우저에 둔다.
// ==========================================
const KEY = 'haegom.voice';
const DEFAULTS = { speak: true, wake: false, name: '해곰', engine: 'browser' };

let cached = null;
const listeners = new Set();
function readSettings() {
  if (cached) return cached;
  try {
    cached = { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(KEY) || '{}') };
  } catch {
    cached = { ...DEFAULTS };
  }
  return cached;
}
export function saveVoiceSettings(change) {
  cached = { ...readSettings(), ...change };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // 기억하지 못해도 이번에는 쓴다
  }
  listeners.forEach((fn) => fn());
}
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const useVoiceSettings = () => useSyncExternalStore(subscribe, readSettings);

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
export const canListen = Boolean(Recognition);
export const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

/**
 * 마이크를 써도 되는지 브라우저에 직접 묻는다 — 허용 창은 여기서 뜬다.
 * 음성 인식만 바로 켜면 창 없이 거절되는 일이 있고, 왜 안 되는지도 알 수 없다.
 * @returns why: '' (써도 된다) 또는 사람에게 보여 줄 까닭, blocked: 허용이 꺼져 있어서 안 된다 (다시 켜면 된다)
 */
async function micCheck() {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return { why: '이 주소에서는 브라우저가 마이크를 내주지 않아요. 해곰이 켜진 PC 에서 localhost 주소로 열거나, https 로 시작하는 주소로 열어 주세요.' };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return { why: '' };
  } catch (error) {
    if (error && (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')) return { why: '마이크를 찾지 못했어요. 마이크가 연결되어 있는지 봐 주세요.' };
    if (error && error.name === 'NotReadableError') return { why: '다른 프로그램이 마이크를 쓰고 있어서 열지 못했어요.' };
    let state = '';
    try {
      state = (await navigator.permissions.query({ name: 'microphone' })).state;
    } catch {
      // 이 브라우저는 알려 주지 않는다
    }
    if (state === 'denied') return { why: '이 사이트에서 마이크가 막혀 있어요. 주소 칸 왼쪽의 단추를 눌러 마이크를 "허용" 으로 바꾼 뒤 다시 눌러 주세요.', blocked: true };
    return { why: '마이크를 쓸 수 없어요. 허용 창이 떴다면 "허용" 을 눌러 주세요. 창이 안 떴다면 컴퓨터 설정에서 이 브라우저의 마이크가 꺼져 있는 거예요 (Mac: 시스템 설정 › 개인정보 보호 및 보안 › 마이크).', blocked: true };
  }
}

/** 한국어 목소리를 고른다 (없으면 브라우저 기본) */
function koreanVoice() {
  const voices = window.speechSynthesis.getVoices();
  return voices.find((v) => v.lang === 'ko-KR') || voices.find((v) => v.lang && v.lang.startsWith('ko')) || null;
}

/**
 * @param onInterim 듣는 중에 받아 적히는 글 (입력 칸에 보여 준다)
 * @param onCommand 다 들은 한마디
 * @returns mode: 'off' | 'wake'(부르기를 기다림) | 'command'(한마디를 듣는 중)
 */
export function useVoice({ onInterim, onCommand }) {
  const settings = useVoiceSettings();
  const [mode, setMode] = useState('off');
  const [speaking, setSpeaking] = useState(false);
  const [problem, setProblem] = useState('');
  const [blocked, setBlocked] = useState(false); // 허용이 꺼져 있다 → "마이크 켜기" 단추를 보여 준다
  const recRef = useRef(null);
  const wantRef = useRef('off'); // 지금 되어 있어야 하는 상태 — 인식이 저절로 끊기면 이것을 보고 다시 켠다
  const speakingRef = useRef(false);
  const handlers = useRef({ onInterim, onCommand });
  const settingsRef = useRef(settings);
  const micOkRef = useRef(false); // 마이크 허용을 한 번 확인했다
  const beginRef = useRef(null); // begin 이 자기 자신을 다시 부를 때 쓴다
  useEffect(() => {
    handlers.current = { onInterim, onCommand };
    settingsRef.current = settings;
  });

  const halt = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onend = null;
      rec.onerror = null;
      try {
        rec.abort();
      } catch {
        // 이미 멈췄다
      }
    }
  }, []);

  const begin = useCallback(
    (kind) => {
      if (!Recognition) return;
      halt();
      wantRef.current = kind;
      if (kind === 'off' || speakingRef.current) {
        setMode(kind === 'off' ? 'off' : kind);
        return;
      }
      const rec = new Recognition();
      rec.lang = 'ko-KR';
      rec.continuous = kind === 'wake';
      rec.interimResults = kind === 'command';
      rec.maxAlternatives = 1;
      rec.onresult = (event) => {
        let finalText = '';
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalText += piece;
          else interim += piece;
        }
        if (kind === 'command') {
          if (interim && handlers.current.onInterim) handlers.current.onInterim(interim.trim());
          if (finalText.trim()) {
            // 한마디를 다 들었다 → 부르기가 켜져 있으면 다시 부름을 기다린다
            wantRef.current = settingsRef.current.wake ? 'wake' : 'off';
            handlers.current.onCommand(finalText.trim());
          }
          return;
        }
        // 부르기를 기다리는 중 — 부름이 들릴 때만 반응한다 (그 밖의 말은 버린다)
        const heard = findWake(finalText, settingsRef.current.name);
        if (!heard.found) return;
        if (heard.rest.length >= 2) handlers.current.onCommand(heard.rest);
        else beginRef.current('command'); // 이름만 불렀다 → 이어서 하는 말을 듣는다
      };
      rec.onerror = (event) => {
        if (event.error === 'service-not-allowed') {
          wantRef.current = 'off';
          setProblem('이 브라우저에는 말을 알아듣는 기능이 꺼져 있어요. Chrome 이나 Safari 로 열어 주세요.');
        } else if (event.error === 'not-allowed') {
          wantRef.current = 'off';
          // 마이크는 허용됐는데도 거절됐다면 브라우저가 음성 인식 자체를 막은 것이다
          micCheck().then((check) => {
            setBlocked(Boolean(check.blocked));
            setProblem(check.why || '이 브라우저는 말 알아듣기를 막아 두었어요. Chrome 이나 Safari 로 열어 주세요.');
          });
        } else if (event.error === 'audio-capture') {
          wantRef.current = 'off';
          setProblem('마이크를 찾지 못했어요.');
        }
      };
      rec.onend = () => {
        if (recRef.current !== rec) return;
        recRef.current = null;
        const want = wantRef.current;
        // 조용하면 브라우저가 스스로 끊는다 — 부르기는 다시 켜고, 한마디 듣기는 거기서 끝낸다
        if (want === 'wake' && !speakingRef.current) setTimeout(() => wantRef.current === 'wake' && !recRef.current && beginRef.current('wake'), 300);
        else if (kind === 'command' && want === 'command') {
          wantRef.current = settingsRef.current.wake ? 'wake' : 'off';
          if (wantRef.current === 'wake') beginRef.current('wake');
          else setMode('off');
        } else if (want === 'off') setMode('off');
      };
      recRef.current = rec;
      setMode(kind);
      setProblem('');
      setBlocked(false);
      const go = () => {
        if (recRef.current !== rec) return; // 묻는 사이에 꺼졌다
        try {
          rec.start();
        } catch {
          recRef.current = null;
        }
      };
      if (micOkRef.current) return go();
      // 처음 한 번은 마이크부터 묻는다 — 허용 창이 여기서 뜬다
      micCheck().then((check) => {
        if (recRef.current !== rec) return;
        if (check.why) {
          recRef.current = null;
          wantRef.current = 'off';
          setMode('off');
          setBlocked(Boolean(check.blocked));
          setProblem(check.why);
          return;
        }
        micOkRef.current = true;
        go();
      });
    },
    [halt]
  );
  useEffect(() => {
    beginRef.current = begin;
  }, [begin]);

  /** 마이크 단추 — 한마디 듣기를 켜고 끈다 */
  const toggle = useCallback(() => {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    if (mode === 'command') begin(settingsRef.current.wake ? 'wake' : 'off');
    else begin('command');
  }, [mode, begin]);

  /** 한마디만 듣는다 (확인을 기다릴 때) */
  const listenOnce = useCallback(() => begin('command'), [begin]);

  /** 소리 내어 읽는다. 읽는 동안에는 듣지 않는다 (제 목소리를 알아듣지 않게) → 다 읽으면 then 을 부른다 */
  const speak = useCallback(
    (text, then) => {
      const say = speakable(text);
      if (!canSpeak || !settingsRef.current.speak || !say) {
        if (then) then();
        return;
      }
      const utterance = new window.SpeechSynthesisUtterance(say);
      utterance.lang = 'ko-KR';
      const voice = koreanVoice();
      if (voice) utterance.voice = voice;
      const done = () => {
        if (!speakingRef.current) return;
        speakingRef.current = false;
        setSpeaking(false);
        if (then) then();
        else if (wantRef.current === 'wake') begin('wake');
      };
      utterance.onend = done;
      utterance.onerror = done;
      speakingRef.current = true;
      setSpeaking(true);
      halt();
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    },
    [begin, halt]
  );

  const hush = useCallback(() => {
    if (canSpeak) window.speechSynthesis.cancel();
    speakingRef.current = false;
    setSpeaking(false);
    if (wantRef.current === 'wake') begin('wake');
  }, [begin]);

  // 부르기 설정을 켜고 끄면 바로 따른다. 화면을 떠나면 마이크를 놓는다
  useEffect(() => {
    if (!Recognition) return undefined;
    if (settings.wake && wantRef.current === 'off') begin('wake');
    if (!settings.wake && wantRef.current === 'wake') begin('off');
    return undefined;
  }, [settings.wake, begin]);
  useEffect(
    () => () => {
      wantRef.current = 'off';
      halt();
      if (canSpeak) window.speechSynthesis.cancel();
    },
    [halt]
  );

  return { supported: canListen, mode, speaking, problem, blocked, settings, toggle, listenOnce, speak, hush };
}
