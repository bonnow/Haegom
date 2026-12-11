import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import WidgetsTabs from '../components/WidgetsTabs';

// ==========================================
// 관리자 > Widgets > Portal content
//   외부 시스템이 아니라 관리자가 직접 채우는 위젯 내용
//   (Company updates · Featured apps · Quick links)
// ==========================================
const SECTIONS = [
  {
    key: 'announcements',
    title: '회사 소식',
    desc: '홈 화면에 보이는 공지예요. 고정한 것이 맨 위에, 나머지는 최신순이에요.',
    addLabel: '공지 추가',
    blank: () => ({ id: '', title: '', body: '', category: '', url: '', pinned: false, publishedAt: new Date().toISOString(), allowedGroups: [] }),
    fields: [
      { key: 'title', label: '제목', type: 'text', required: true, placeholder: '이번 주말 급여 시스템 점검' },
      { key: 'body', label: '본문', type: 'textarea', placeholder: '사람들이 알아야 할 내용을 몇 줄로.' },
      { key: 'category', label: '표시 이름', type: 'text', placeholder: 'IT · 인사 · 총무' },
      { key: 'url', label: '자세히 보기 링크', type: 'text', placeholder: 'https://intranet.example.com/notice/123' },
      { key: 'pinned', label: '맨 위에 고정', type: 'checkbox' },
    ],
    summary: (item) => item.title || '이름 없음',
  },
  {
    key: 'featuredApps',
    title: '추천 앱',
    desc: '모두가 빨리 찾았으면 하는 앱.',
    addLabel: '앱 추가',
    blank: () => ({ id: '', name: '', description: '', icon: '', url: '', allowedGroups: [] }),
    fields: [
      { key: 'name', label: '이름', type: 'text', required: true, placeholder: '경비' },
      { key: 'description', label: '설명', type: 'text', placeholder: '출장비와 카드 사용 내역 청구' },
      { key: 'icon', label: '아이콘', type: 'text', placeholder: '💳', maxLength: 8 },
      { key: 'url', label: '링크', type: 'text', required: true, placeholder: 'https://expenses.example.com' },
    ],
    summary: (item) => item.name || '이름 없음',
  },
  {
    key: 'quickLinks',
    title: '바로 가기',
    desc: '한 줄짜리 짧은 바로 가기. 고정하지 않은 링크는 사람들이 숨길 수 있고, 자기 링크를 옆에 추가할 수 있어요.',
    addLabel: '링크 추가',
    blank: () => ({ id: '', label: '', icon: '', url: '', locked: false, allowedGroups: [] }),
    fields: [
      { key: 'label', label: '표시 이름', type: 'text', required: true, placeholder: '회의실 예약' },
      { key: 'icon', label: '아이콘', type: 'text', placeholder: '📅', maxLength: 8 },
      { key: 'url', label: '링크', type: 'text', required: true, placeholder: 'https://rooms.example.com' },
      { key: 'locked', label: '고정 — 사람들이 숨길 수 없어요', type: 'checkbox' },
    ],
    summary: (item) => item.label || '이름 없음',
  },
];

function groupsText(item) {
  return (item.allowedGroups || []).join(', ');
}

export default function PortalContentPage() {
  const [content, setContent] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/widgets/content')
      .then((res) => {
        if (!cancelled) setContent(res.data);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '포털 내용을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">화면 내용</h2>
        <p className="adm-page-desc">
          ServiceNow, Jira, Microsoft 365 에서 가져오는 위젯은 알아서 채워져요. 이 세 가지는 직접 쓰는 것이고, 여기 저장한 내용이 홈 화면에 보여요.
        </p>
      </header>

      <WidgetsTabs />

      {loadError && <div className="adm-alert error">{loadError}</div>}
      {!content && !loadError && <p className="adm-help">불러오는 중…</p>}

      {content &&
        SECTIONS.map((section) => (
          <SectionEditor key={section.key} section={section} initial={content[section.key]} maxItems={content.maxItems} />
        ))}
    </div>
  );
}

function SectionEditor({ section, initial, maxItems }) {
  const [items, setItems] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const dirty = JSON.stringify(items) !== JSON.stringify(saved);

  function update(index, changes) {
    setItems(items.map((item, i) => (i === index ? { ...item, ...changes } : item)));
    setMessage(null);
  }

  function move(index, delta) {
    const next = [...items];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setItems(next);
    setMessage(null);
  }

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put(`/admin/widgets/content/${section.key}`, { items });
      setItems(res.data[section.key]);
      setSaved(res.data[section.key]);
      setMessage({ type: 'success', text: '저장했어요. 사람들이 다음에 들어올 때 보여요.' });
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, '저장하지 못했어요.') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">{section.title}</h3>
          <p className="adm-card-desc">{section.desc}</p>
        </div>
        <div className="adm-footer-right">
          <button
            type="button"
            className="adm-btn secondary"
            disabled={items.length >= maxItems}
            onClick={() => {
              setItems([...items, section.blank()]);
              setMessage(null);
            }}
          >
            {section.addLabel}
          </button>
          <button type="button" className="adm-btn primary" disabled={!dirty || saving} onClick={save}>
            {saving ? '저장하는 중…' : '저장'}
          </button>
        </div>
      </div>

      {message && <div className={message.type === 'error' ? 'adm-alert error' : 'adm-alert success'}>{message.text}</div>}

      {items.length === 0 && (
        <div className="adm-empty">
          <strong>아직 아무것도 없어요</strong>
          <span>첫 항목을 추가하기 전에는 위젯에 짧은 안내 글이 보여요.</span>
        </div>
      )}

      {items.map((item, index) => (
        <fieldset key={index} className="adm-fieldset">
          <legend>{section.summary(item)}</legend>
          {section.fields.map((field) => (
            <div className="adm-field" key={field.key}>
              <label className="adm-label" htmlFor={`${section.key}-${index}-${field.key}`}>
                {field.label}
                {field.required ? ' *' : ''}
              </label>
              {field.type === 'textarea' && (
                <textarea
                  id={`${section.key}-${index}-${field.key}`}
                  className="adm-input adm-textarea"
                  rows={3}
                  placeholder={field.placeholder}
                  value={item[field.key] || ''}
                  onChange={(event) => update(index, { [field.key]: event.target.value })}
                />
              )}
              {field.type === 'text' && (
                <input
                  id={`${section.key}-${index}-${field.key}`}
                  className="adm-input"
                  type="text"
                  maxLength={field.maxLength || 200}
                  placeholder={field.placeholder}
                  value={item[field.key] || ''}
                  onChange={(event) => update(index, { [field.key]: event.target.value })}
                />
              )}
              {field.type === 'checkbox' && (
                <input
                  id={`${section.key}-${index}-${field.key}`}
                  type="checkbox"
                  checked={Boolean(item[field.key])}
                  onChange={(event) => update(index, { [field.key]: event.target.checked })}
                />
              )}
            </div>
          ))}

          <div className="adm-field">
            <label className="adm-label" htmlFor={`${section.key}-${index}-groups`}>
              볼 수 있는 사람
            </label>
            <input
              id={`${section.key}-${index}-groups`}
              className="adm-input"
              type="text"
              placeholder="모두 — 또는 쉼표로 구분한 IdP 그룹"
              value={groupsText(item)}
              onChange={(event) => update(index, { allowedGroups: event.target.value.split(',').map((g) => g.trim()).filter(Boolean) })}
            />
          </div>

          <div className="adm-footer-right">
            <button type="button" className="adm-btn secondary small" onClick={() => move(index, -1)} disabled={index === 0}>
              ↑
            </button>
            <button type="button" className="adm-btn secondary small" onClick={() => move(index, 1)} disabled={index === items.length - 1}>
              ↓
            </button>
            <button
              type="button"
              className="adm-btn secondary small"
              onClick={() => {
                setItems(items.filter((_, i) => i !== index));
                setMessage(null);
              }}
            >
              삭제
            </button>
          </div>
        </fieldset>
      ))}
    </div>
  );
}
