import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import WidgetsTabs from '../components/WidgetsTabs';
import WidgetContent from '../../portal/widgets/WidgetContent';
import { GAP, ROW_HEIGHT } from '../../portal/widgets/WidgetGrid';
import { statusBadge, formatBytes } from '../components/customWidgetStatus';
import { downloadStarterTemplate } from '../components/customWidgetTemplate';

const MAX_HTML_BYTES = 512 * 1024;
// 포털 홈 그리드(최대 1100px, 12열) 기준 한 칸 너비 — 미리보기 크기 계산용
const PREVIEW_COL_WIDTH = (1100 - GAP * 11) / 12;

const EMPTY_FORM = {
  title: '',
  description: '',
  icon: '🧩',
  defaultW: 4,
  defaultH: 4,
  minW: 3,
  minH: 3,
  maxW: 12,
  maxH: 8,
  visibilityMode: 'all',
  groups: '',
};

function widgetToForm(widget) {
  return {
    title: widget.title,
    description: widget.description,
    icon: widget.icon,
    defaultW: widget.defaultSize.w,
    defaultH: widget.defaultSize.h,
    minW: widget.minSize.w,
    minH: widget.minSize.h,
    maxW: widget.maxSize.w,
    maxH: widget.maxSize.h,
    visibilityMode: widget.visibility.mode,
    groups: widget.visibility.groups.join(', '),
  };
}

function formToPayload(form) {
  return {
    title: form.title,
    description: form.description,
    icon: form.icon,
    defaultSize: { w: Number(form.defaultW), h: Number(form.defaultH) },
    minSize: { w: Number(form.minW), h: Number(form.minH) },
    maxSize: { w: Number(form.maxW), h: Number(form.maxH) },
    visibility: { mode: form.visibilityMode, groups: form.groups },
  };
}

function uploadHtml(type, file) {
  return api.post(`/admin/widgets/custom/${encodeURIComponent(type)}/versions`, file.text, {
    headers: { 'Content-Type': 'text/html', 'X-Filename': encodeURIComponent(file.name) },
  });
}

function HtmlFilePicker({ id, file, onChange, error }) {
  async function handleChange(event) {
    const picked = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!picked) return;
    if (picked.size > MAX_HTML_BYTES) {
      onChange(null, `“${picked.name}” 은(는) ${formatBytes(picked.size)} 이에요. 최대 512 KB 까지 돼요.`);
      return;
    }
    onChange({ name: picked.name, bytes: picked.size, text: await picked.text() }, '');
  }

  return (
    <div className="adm-file-picker">
      <label htmlFor={id} className="adm-btn secondary">
        {file ? '다른 파일 고르기' : 'HTML 파일 고르기'}
      </label>
      <input id={id} type="file" accept=".html,.htm,text/html" onChange={handleChange} className="adm-file-input" />
      <span className="adm-file-name">{file ? `${file.name} · ${formatBytes(file.bytes)}` : '고른 파일 없음'}</span>
      {error && <p className="adm-field-error">{error}</p>}
    </div>
  );
}

function SizeFields({ form, set }) {
  const rows = [
    ['최소', 'minW', 'minH'],
    ['기본', 'defaultW', 'defaultH'],
    ['최대', 'maxW', 'maxH'],
  ];
  return (
    <table className="adm-size-table">
      <thead>
        <tr>
          <th scope="col">크기</th>
          <th scope="col">너비 (칸)</th>
          <th scope="col">높이 (줄)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, wKey, hKey]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>
              <input
                className="adm-input"
                type="number"
                min={1}
                max={12}
                aria-label={`${label} width`}
                value={form[wKey]}
                onChange={(e) => set(wKey, e.target.value)}
              />
            </td>
            <td>
              <input
                className="adm-input"
                type="number"
                min={1}
                max={12}
                aria-label={`${label} height`}
                value={form[hKey]}
                onChange={(e) => set(hKey, e.target.value)}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ==========================================
// 관리자 > Widgets > Custom widgets > 새 위젯 / 관리
// ==========================================
export default function CustomWidgetEditorPage() {
  const { type } = useParams();
  const isNew = !type;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [widget, setWidget] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loadError, setLoadError] = useState('');
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(
    searchParams.get('error') === 'upload'
      ? { type: 'error', text: '위젯은 만들었지만 HTML 을 올리지 못했어요. 아래에서 파일을 다시 올려 주세요.' }
      : null
  );
  const [previewVersion, setPreviewVersion] = useState(null);
  const [previewSize, setPreviewSize] = useState('default');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (isNew) return undefined;
    let cancelled = false;
    api
      .get(`/admin/widgets/custom/${encodeURIComponent(type)}`)
      .then((res) => {
        if (cancelled) return;
        setWidget(res.data);
        setForm(widgetToForm(res.data));
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '이 위젯을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, [isNew, type]);

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function applyWidget(next, text) {
    setWidget(next);
    setForm(widgetToForm(next));
    setMessage(text ? { type: 'success', text } : null);
  }

  async function run(label, action, fallback) {
    setBusy(label);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, fallback) });
    }
    setBusy('');
  }

  // ---------- 새 위젯 ----------
  async function handleCreate(event) {
    event.preventDefault();
    if (!file) {
      setFileError('이 위젯의 HTML 파일을 골라 주세요.');
      return;
    }
    setBusy('create');
    setMessage(null);
    let created = null;
    try {
      const res = await api.post('/admin/widgets/custom', formToPayload(form));
      created = res.data;
      await uploadHtml(created.type, file);
      navigate(`/admin/widgets/custom/${created.type}`, { replace: true });
    } catch (err) {
      if (created) {
        navigate(`/admin/widgets/custom/${created.type}?error=upload`, { replace: true });
        return;
      }
      setMessage({ type: 'error', text: getErrorMessage(err, '위젯을 만들지 못했어요.') });
      setBusy('');
    }
  }

  // ---------- 기존 위젯 ----------
  function handleSaveDetails(event) {
    event.preventDefault();
    run(
      'details',
      async () => {
        const res = await api.put(`/admin/widgets/custom/${encodeURIComponent(type)}`, formToPayload(form));
        applyWidget(res.data, '정보를 저장했어요.');
      },
      '정보를 저장하지 못했어요.'
    );
  }

  function handleUpload() {
    if (!file) {
      setFileError('먼저 HTML 파일을 골라 주세요.');
      return;
    }
    run(
      'upload',
      async () => {
        const res = await uploadHtml(type, file);
        const latest = res.data.versions[res.data.versions.length - 1];
        applyWidget(res.data, `버전 ${latest.version} 을(를) 올렸어요. 미리 보고 괜찮으면 게시하세요.`);
        setPreviewVersion(latest.version);
        setFile(null);
      },
      '올리지 못했어요.'
    );
  }

  function handlePublish(version) {
    run(
      `publish-${version}`,
      async () => {
        const res = await api.post(`/admin/widgets/custom/${encodeURIComponent(type)}/publish`, { version });
        applyWidget(res.data, `버전 ${version} 을(를) 쓰고 있어요.`);
      },
      '이 버전을 게시하지 못했어요.'
    );
  }

  function handleUnpublish() {
    run(
      'unpublish',
      async () => {
        const res = await api.post(`/admin/widgets/custom/${encodeURIComponent(type)}/unpublish`);
        applyWidget(res.data, '게시를 취소했어요. 다시 게시하기 전에는 아무에게도 보이지 않아요.');
      },
      '게시를 취소하지 못했어요.'
    );
  }

  function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    run(
      'delete',
      async () => {
        await api.delete(`/admin/widgets/custom/${encodeURIComponent(type)}`);
        navigate('/admin/widgets/custom', { replace: true });
      },
      '위젯을 삭제하지 못했어요.'
    );
  }

  if (loadError) {
    return (
      <div className="adm-page wide">
        <WidgetsTabs />
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!isNew && !widget) {
    return (
      <div className="adm-page wide">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  const badge = widget ? statusBadge(widget) : null;
  const versions = widget ? [...widget.versions].reverse() : [];
  const shownVersion = previewVersion || (widget && (widget.publishedVersion || (versions[0] && versions[0].version)));
  const sizeByKey = {
    min: [Number(form.minW), Number(form.minH)],
    default: [Number(form.defaultW), Number(form.defaultH)],
    max: [Number(form.maxW), Number(form.maxH)],
  };
  const [previewW, previewH] = sizeByKey[previewSize].map((n) => Math.min(12, Math.max(1, n || 1)));
  const previewDefinition = {
    type: widget ? widget.type : 'custom_preview',
    title: form.title || '이름 없는 위젯',
    source: 'custom',
    version: shownVersion,
  };

  const detailsForm = (
    <>
      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="cw-title">
            이름
          </label>
          <input id="cw-title" className="adm-input" value={form.title} onChange={(e) => set('title', e.target.value)} maxLength={60} required />
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="cw-icon">
            아이콘
          </label>
          <input id="cw-icon" className="adm-input" value={form.icon} onChange={(e) => set('icon', e.target.value)} maxLength={8} />
          <p className="adm-help">위젯 고르기 화면에 보이는 이모지.</p>
        </div>
      </div>
      <div className="adm-field">
        <label className="adm-label" htmlFor="cw-desc">
          설명
        </label>
        <input
          id="cw-desc"
          className="adm-input"
          value={form.description}
          onChange={(e) => set('description', e.target.value)}
          maxLength={200}
          placeholder="이 위젯으로 할 수 있는 것"
        />
      </div>

      <div className="adm-field">
        <span className="adm-label">화면에서의 크기</span>
        <SizeFields form={form} set={set} />
        <p className="adm-help">화면은 12칸이고 한 줄은 약 60px 예요. 사람들이 최소와 최대 사이에서 크기를 바꿀 수 있어요.</p>
      </div>

      <fieldset className="adm-fieldset">
        <legend className="adm-label">볼 수 있는 사람</legend>
        <label className="adm-radio">
          <input type="radio" name="cw-visibility" checked={form.visibilityMode === 'all'} onChange={() => set('visibilityMode', 'all')} />
          모두
        </label>
        <label className="adm-radio">
          <input type="radio" name="cw-visibility" checked={form.visibilityMode === 'groups'} onChange={() => set('visibilityMode', 'groups')} />
          특정 그룹
        </label>
        {form.visibilityMode === 'groups' && (
          <div className="adm-field">
            <input
              className="adm-input mono"
              aria-label="그룹"
              value={form.groups}
              onChange={(e) => set('groups', e.target.value)}
              placeholder="hr-team, managers"
            />
            <p className="adm-help">로그인 시스템이 보내는 그룹 값과 맞춰요. 쉼표로 구분하세요.</p>
          </div>
        )}
      </fieldset>
    </>
  );

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <Link to="/admin/widgets/custom" className="adm-back-link">
          ← 직접 만든 위젯
        </Link>
        <div className="adm-title-row">
          <h2 className="adm-page-title">
            {isNew ? '새 위젯 만들기' : `${widget.icon} ${widget.title}`}
          </h2>
          {badge && <span className={badge.className}>{badge.label}</span>}
        </div>
        {!isNew && <p className="adm-page-desc mono">{widget.type}</p>}
      </header>

      <WidgetsTabs />

      {message && (
        <div className={`adm-alert ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {isNew ? (
        <form className="adm-card" onSubmit={handleCreate}>
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">위젯 정보</h3>
              <p className="adm-card-desc">위젯은 초안으로 시작해요. 다른 사람이 보기 전에 미리 볼 수 있어요.</p>
            </div>
            <button type="button" className="adm-btn ghost" onClick={downloadStarterTemplate}>
              예시 파일 받기
            </button>
          </div>
          {detailsForm}
          <div className="adm-field">
            <span className="adm-label">HTML 파일</span>
            <HtmlFilePicker
              id="cw-file-new"
              file={file}
              error={fileError}
              onChange={(picked, err) => {
                setFile(picked);
                setFileError(err);
              }}
            />
          </div>
          <div className="adm-editor-footer">
            <span />
            <div className="adm-footer-right">
              <Link to="/admin/widgets/custom" className="adm-btn ghost adm-link-btn">
                취소
              </Link>
              <button type="submit" className="adm-btn primary" disabled={busy === 'create'}>
                {busy === 'create' ? '만드는 중…' : '초안 만들기'}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <>
          <div className="adm-two-col">
            <form className="adm-card" onSubmit={handleSaveDetails}>
              <div className="adm-card-header">
                <h3 className="adm-card-title">정보</h3>
              </div>
              {detailsForm}
              <div className="adm-editor-footer">
                <span className="adm-help">
                  마지막 수정 {new Date(widget.updatedAt).toLocaleString()} 수정한 사람: {widget.updatedBy}
                </span>
                <button type="submit" className="adm-btn primary" disabled={busy === 'details'}>
                  {busy === 'details' ? '저장하는 중…' : '정보 저장'}
                </button>
              </div>
            </form>

            <div className="adm-card">
              <div className="adm-card-header">
                <div>
                  <h3 className="adm-card-title">미리 보기</h3>
                  <p className="adm-card-desc">
                    {shownVersion ? `버전 ${shownVersion}${shownVersion === widget.publishedVersion ? ' (사용 중)' : ''}` : '미리 보려면 버전을 올리세요'}
                  </p>
                </div>
                <div className="adm-segmented-small" role="radiogroup" aria-label="미리 보기 크기">
                  {[
                    ['min', '최소'],
                    ['default', '기본'],
                    ['max', '최대'],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={previewSize === key}
                      className={previewSize === key ? 'active' : ''}
                      onClick={() => setPreviewSize(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="adm-preview-stage">
                {shownVersion ? (
                  <div
                    className="adm-preview-card"
                    style={{
                      width: previewW * PREVIEW_COL_WIDTH + (previewW - 1) * GAP,
                      height: previewH * ROW_HEIGHT + (previewH - 1) * GAP,
                    }}
                  >
                    <div className="wg-card">
                      <div className="wg-card-header">
                        <h3 className="wg-card-title">{previewDefinition.title}</h3>
                      </div>
                      <div className="wg-card-body">
                        <WidgetContent
                          key={`${shownVersion}-${previewSize}`}
                          widget={{ i: 'preview', type: previewDefinition.type }}
                          definition={previewDefinition}
                          previewSrc={`/api/widgets/custom/${encodeURIComponent(widget.type)}/frame?preview=1&version=${shownVersion}`}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="adm-empty">
                    <strong>아직 미리 볼 것이 없어요</strong>
                    <span>아래에서 위젯의 HTML 파일을 올리세요.</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">버전</h3>
                <p className="adm-card-desc">올릴 때마다 새 버전이 돼요. 게시하면 모두가 그 버전을 보고, 이전 버전을 게시하면 되돌릴 수 있어요.</p>
              </div>
            </div>
            <div className="adm-upload-row">
              <HtmlFilePicker
                id="cw-file-version"
                file={file}
                error={fileError}
                onChange={(picked, err) => {
                  setFile(picked);
                  setFileError(err);
                }}
              />
              <button type="button" className="adm-btn primary" onClick={handleUpload} disabled={!file || busy === 'upload'}>
                {busy === 'upload' ? '올리는 중…' : '새 버전으로 올리기'}
              </button>
            </div>

            {versions.length > 0 && (
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th scope="col">버전</th>
                      <th scope="col">파일</th>
                      <th scope="col">올린 날</th>
                      <th scope="col">
                        <span className="wg-sr-only">동작</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((v) => {
                      const isLive = widget.status === 'published' && widget.publishedVersion === v.version;
                      return (
                        <tr key={v.version} className={shownVersion === v.version ? 'selected' : ''}>
                          <td>
                            <strong>v{v.version}</strong> {isLive && <span className="adm-badge success">사용 중</span>}
                          </td>
                          <td>
                            <span className="mono">{v.filename}</span>
                            <span className="adm-table-sub">
                              {formatBytes(v.bytes)} · sha256 {v.sha256.slice(0, 10)}
                            </span>
                          </td>
                          <td>
                            {new Date(v.uploadedAt).toLocaleString()}
                            <span className="adm-table-sub">{v.uploadedBy}</span>
                          </td>
                          <td className="adm-table-actions">
                            <button
                              type="button"
                              className="adm-btn ghost small"
                              onClick={() => setPreviewVersion(v.version)}
                              disabled={shownVersion === v.version}
                            >
                              {shownVersion === v.version ? '미리 보는 중' : '미리 보기'}
                            </button>
                            {!isLive && (
                              <button
                                type="button"
                                className="adm-btn secondary small"
                                onClick={() => handlePublish(v.version)}
                                disabled={busy === `publish-${v.version}`}
                              >
                                {busy === `publish-${v.version}` ? '게시하는 중…' : '게시'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">공개 상태</h3>
                <p className="adm-card-desc">
                  게시를 취소하면 위젯이 모든 곳에서 숨겨져요. 사람들이 이미 놓아 둔 화면에서도요. 삭제되지는 않아요.
                </p>
              </div>
              <div className="adm-footer-right">
                {widget.status === 'published' && (
                  <button type="button" className="adm-btn secondary" onClick={handleUnpublish} disabled={busy === 'unpublish'}>
                    게시 취소
                  </button>
                )}
                <button type="button" className="adm-btn danger" onClick={handleDelete} disabled={busy === 'delete'}>
                  {confirmDelete ? '삭제하려면 한 번 더 누르세요' : '위젯 삭제'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
