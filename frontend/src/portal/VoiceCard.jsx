import { useState } from 'react';
import { canListen, canSpeak, saveVoiceSettings, useVoiceSettings } from '../chat/useVoice';

// ==========================================
// 내 계정 › 음성 — 말로 시키고 소리로 듣기
//   이 설정은 이 기기(브라우저)에만 적용된다: 사무실 PC 는 항상 듣게, 휴대폰은 단추만 쓰게 따로 둘 수 있다.
// ==========================================
export default function VoiceCard() {
  const settings = useVoiceSettings();
  const [name, setName] = useState(settings.name);
  const secure = typeof window === 'undefined' || window.isSecureContext;

  function test() {
    if (!canSpeak) return;
    const utterance = new window.SpeechSynthesisUtterance(`안녕하세요, ${settings.name}이에요. 이렇게 소리로 답할게요.`);
    utterance.lang = 'ko-KR';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  return (
    <section className="adm-card voice-card" id="voice">
      <h2 className="adm-card-title">음성</h2>
      <p className="adm-card-desc">말로 시키고 소리로 들을 수 있어요. 대화 화면의 마이크 단추를 누르고 말하면 돼요. 이 설정은 지금 쓰는 이 기기에만 적용돼요.</p>

      {!canListen && (
        <div className="adm-alert warning">여기서는 음성 인식을 쓸 수 없어요. Chrome · Edge · Safari 에서 열어 주세요. 해곰 앱이라면 해곰 아이콘 메뉴의 "브라우저로 열기" 를 누르면 돼요.</div>
      )}
      {canListen && !secure && (
        <div className="adm-alert warning">
          이 주소에서는 브라우저가 마이크를 막아요. 해곰이 깔린 PC 에서 열거나, 사무실 밖 접속 주소(https)로 열어야 해요.
        </div>
      )}

      <label className="voice-row">
        <input type="checkbox" checked={settings.speak} onChange={(e) => saveVoiceSettings({ speak: e.target.checked })} disabled={!canSpeak} />
        <span>
          <strong>소리로 답하기</strong>
          <small>말로 물은 것에는 답을 소리로도 읽어 줘요. 글로 물으면 읽지 않아요.</small>
        </span>
      </label>
      <label className="voice-row">
        <input type="checkbox" checked={settings.wake} onChange={(e) => saveVoiceSettings({ wake: e.target.checked })} disabled={!canListen} />
        <span>
          <strong>이름을 부르면 듣기</strong>
          <small>
            대화 화면이 열려 있는 동안 “{settings.name}아” 하고 부르면 듣기 시작해요. 켜 두면 이 기기의 마이크가 계속 켜져 있어요. 화면을 닫으면
            듣지 않아요.
          </small>
        </span>
      </label>

      <form
        className="voice-name"
        onSubmit={(e) => {
          e.preventDefault();
          const next = name.trim().slice(0, 10) || '해곰';
          setName(next);
          saveVoiceSettings({ name: next });
        }}
      >
        <label htmlFor="voice-name">부르는 이름</label>
        <div className="voice-name-row">
          <input id="voice-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={10} />
          <button type="submit" className="adm-btn secondary" disabled={name.trim() === settings.name}>
            바꾸기
          </button>
          <button type="button" className="adm-btn secondary" onClick={test} disabled={!canSpeak}>
            목소리 들어 보기
          </button>
        </div>
        <p className="voice-hint">두세 글자의 또렷한 이름이 잘 들려요. 예: 해곰, 민지, 비서</p>
      </form>

      <fieldset className="voice-engine">
        <legend>말소리를 알아듣는 곳</legend>
        <label>
          <input type="radio" name="voice-engine" checked={settings.engine === 'browser'} onChange={() => saveVoiceSettings({ engine: 'browser' })} />
          <span>
            <strong>브라우저</strong>
            <small>빠르고 정확해요. 말소리가 브라우저를 만든 회사(Google · Apple · Microsoft)의 서버로 가서 글로 바뀌어요.</small>
          </span>
        </label>
        <label className="disabled">
          <input type="radio" name="voice-engine" disabled />
          <span>
            <strong>이 PC 안에서 (준비 중)</strong>
            <small>말소리가 사무실 밖으로 나가지 않아요. 조금 느리고 PC 가 좋아야 해요.</small>
          </span>
        </label>
      </fieldset>
    </section>
  );
}
