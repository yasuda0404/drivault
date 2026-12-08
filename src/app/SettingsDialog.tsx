/**
 * 設定(この端末のブラウザに保存)。
 */
import { useEffect, useRef } from 'react';
import { SHRINK_SIZES, type Theme, updateSettings, useSettings } from './settings';

const THEME_LABELS: [Theme, string][] = [
  ['auto', '自動(OS の設定に合わせる)'],
  ['light', 'ライト'],
  ['dark', 'ダーク'],
];

export function SettingsDialog(props: { onClose: () => void }) {
  const settings = useSettings();
  const first = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="settings" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <h2 id="settings-title">設定</h2>
        <p className="hint">この端末のブラウザに保存します。</p>

        <fieldset>
          <legend>表示</legend>
          <label>
            画面の色
            <select ref={first} value={settings.theme} onChange={(e) => updateSettings({ theme: e.target.value as Theme })}>
              {THEME_LABELS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>

        <fieldset>
          <legend>画像</legend>
          <label>
            <input
              type="checkbox"
              checked={settings.editorImages}
              onChange={(e) => updateSettings({ editorImages: e.target.checked })}
            />
            編集画面で、リンクの下に画像を表示する
          </label>
          <label>
            <input
              type="checkbox"
              checked={settings.shrinkImages}
              onChange={(e) => updateSettings({ shrinkImages: e.target.checked })}
            />
            大きな写真を縮小してからアップロードする
          </label>
          <label className="indent">
            長辺
            <select
              value={settings.shrinkMaxPx}
              disabled={!settings.shrinkImages}
              onChange={(e) => updateSettings({ shrinkMaxPx: Number(e.target.value) })}
            >
              {SHRINK_SIZES.map((px) => (
                <option key={px} value={px}>
                  {px}px
                </option>
              ))}
            </select>
            まで
          </label>
          <p className="hint indent">
            JPEG・PNG・WebP が対象です。縮小すると、撮影日時や位置情報などの情報は残りません。元の画像は手元に残ります。
          </p>
        </fieldset>

        <div className="row">
          <button type="button" className="primary" onClick={props.onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
