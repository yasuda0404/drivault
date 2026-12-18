import { useLiveQuery } from 'dexie-react-hooks';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { db, type Entry } from '../vault/db';
import { renameNote, retitle, trashNote } from '../vault/notes';
import type { SaveState } from '../vault/saver';
import { fetchContent } from '../vault/sync';
import { displayName } from '../vault/tree';
import { driveClient, ensureFreshToken, errorText, useAuth } from './auth-store';
import type { EditorApi, FileSource } from './Editor';
import { fontStyle, useFolderConfig } from './folder-settings';
import { saver, useSaveState } from './saver-store';
import { waitForPrintable } from './print';
import { linkForEntry, prepareImages } from './upload-store';

// エディタ(CodeMirror)とプレビュー(unified)は大きいので、必要になってから読み込む
const Editor = lazy(() => import('./Editor').then((m) => ({ default: m.Editor })));
const Preview = lazy(() => import('./Preview').then((m) => ({ default: m.Preview })));

export type ViewMode = 'edit' | 'preview';
const MODE_KEY = 'drivault.viewMode';

function loadMode(): ViewMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'preview' ? 'preview' : 'edit';
  } catch {
    return 'edit';
  }
}

export function NoteView(props: {
  id: string;
  onNavigate: (id: string) => void;
  onTrashed: () => void;
  /** タグをクリックしたとき、その語で検索する */
  onSearch: (query: string) => void;
  /** 作った直後のノート。題名の入力欄を開いた状態で表示する */
  renameOnOpen: boolean;
}) {
  const { id, onNavigate, onTrashed } = props;
  const auth = useAuth();
  const [mode, setModeState] = useState<ViewMode>(loadMode);
  const setMode = useCallback((m: ViewMode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* 覚えておけなくても動作には関係ない */
    }
  }, []);

  // Cmd+E(Windows では Ctrl+E)で編集と閲覧を切り替える(Obsidian と同じ)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setMode(mode === 'edit' ? 'preview' : 'edit');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, setMode]);

  // ---- 印刷 ----
  // 編集中でも閲覧表示(Markdown を整形したもの)を印刷する。画像は読み込み終わってから印刷ダイアログを開く
  // printing: 'button' はボタン・⌘P から(画像を待ってから印刷する)、'browser' はブラウザのメニューから(もう印刷が始まっている)
  const [printing, setPrinting] = useState<'button' | 'browser' | null>(null);
  const printingRef = useRef(printing);
  printingRef.current = printing;
  const printRoot = useRef<HTMLDivElement>(null);
  const print = useCallback(() => {
    if (!printingRef.current) setPrinting('button');
  }, []);

  // ⌘P(Windows では Ctrl+P)はこちらの印刷にする
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        print();
      }
    };
    // ブラウザのメニューから印刷したときも、閲覧表示を出す(画像は読み込めているものだけ)
    const before = () => {
      if (!printingRef.current) flushSync(() => setPrinting('browser'));
    };
    const after = () => setPrinting(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, [print]);

  // null: DB に無い、undefined: 読み込み中
  const entry = useLiveQuery(async () => (await db.entries.get(id)) ?? null, [id]);
  const content = useLiveQuery(async () => (await db.contents.get(id)) ?? null, [id]);
  const saveState = useSaveState(id);
  // フォントは、ノートのあるフォルダの設定(__init__.md)から
  const folderPath = entry?.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
  const folderConfig = useFolderConfig(entry?.vaultId ?? '', folderPath);
  const [fetchError, setFetchError] = useState<string | null>(null);
  /** 画像を入れたときの知らせ(入れなかったファイルなど) */
  const [insertNotice, setInsertNotice] = useState<string | null>(null);
  const editorApi = useRef<EditorApi>(null);
  const picker = useRef<HTMLInputElement>(null);

  const dirty = content?.dirty === 1;
  const stale = !!entry && !!content && entry.revision !== undefined && content.revision !== entry.revision;
  // 未保存の編集があるノートは取り直さない(上書きしてしまうため)
  const needsFetch = entry != null && (content === null || (stale && !dirty)) && auth.status === 'signed-in';

  // 本文が無い・古いノートを開いたら、その場で取る
  useEffect(() => {
    if (!needsFetch || !entry) return;
    let cancelled = false;
    setFetchError(null);
    fetchContent(driveClient(), entry).catch((e: unknown) => {
      if (!cancelled) setFetchError(errorText(e));
    });
    return () => {
      cancelled = true;
    };
  }, [needsFetch, entry]);

  const onChange = useCallback(
    (text: string) => {
      saver.edit(id, text).catch((e: unknown) => setFetchError(errorText(e)));
    },
    [id],
  );
  // 画像をアップロード待ちに入れ、ノートに書くリンクを返す
  const vaultId = entry?.vaultId;
  const notePath = entry?.path;
  const onInsertFiles = useCallback(
    async (files: File[], source: FileSource): Promise<string> => {
      if (!vaultId || notePath === undefined) return '';
      try {
        const r = await prepareImages(vaultId, notePath, files, source);
        setInsertNotice(r.skipped.length ? r.skipped.join('\n') : null);
        return r.text;
      } catch (e) {
        setInsertNotice(`画像を入れられませんでした — ${errorText(e)}`);
        return '';
      }
    },
    [vaultId, notePath],
  );

  // ファイルツリーから落としたノート・ファイルへのリンク
  const onInsertEntry = useCallback(
    async (entryId: string) => {
      if (!vaultId || notePath === undefined) return null;
      try {
        return await linkForEntry(vaultId, notePath, entryId);
      } catch (e) {
        setInsertNotice(`リンクを入れられませんでした — ${errorText(e)}`);
        return null;
      }
    },
    [vaultId, notePath],
  );

  const onSaveNow = useCallback(() => {
    void ensureFreshToken().then(() => saver.saveNow(id));
  }, [id]);

  const overwrite = () => {
    void ensureFreshToken().then(() => saver.overwrite(id));
  };
  const discard = () => {
    if (!entry || !confirm('このノートの未保存の編集を捨てて、Drive の版を読み込みます。よろしいですか?')) return;
    ensureFreshToken()
      .then(() => fetchContent(driveClient(), entry, { discard: true }))
      .then(() => saver.forget(id))
      .catch((e: unknown) => setFetchError(errorText(e)));
  };

  const trash = () => {
    if (!entry) return;
    const warning = dirty ? '\n\nDrive にまだ保存していない編集があります。それも失われます。' : '';
    if (!confirm(`「${displayName(entry)}」を Drive のゴミ箱へ移します(30 日間は Drive から戻せます)。${warning}`)) return;
    ensureFreshToken()
      .then(() => trashNote(driveClient(), id))
      .then(() => {
        saver.forget(id);
        onTrashed();
      })
      .catch((e: unknown) => setFetchError(`ゴミ箱へ移せませんでした — ${errorText(e)}`));
  };

  // ボタンから印刷するとき: 画像を待ってから印刷ダイアログを開く。PDF に保存するときの名前はノートの題名に
  const title = entry ? displayName(entry) : '';
  useEffect(() => {
    if (printing !== 'button') return;
    let cancelled = false;
    const prevTitle = document.title;
    void waitForPrintable(() => printRoot.current).then(() => {
      if (cancelled) return;
      document.title = title;
      window.print();
    });
    return () => {
      cancelled = true;
      document.title = prevTitle;
    };
  }, [printing, title]);

  if (entry === undefined || content === undefined) return null;
  if (entry === null) return <p className="empty">このノートは Vault にありません。</p>;

  return (
    <article className="note" style={fontStyle(folderConfig)}>
      <header className="note-header">
        <div className="note-title-row">
          <NoteTitle entry={entry} canRename={auth.status === 'signed-in'} startEditing={props.renameOnOpen} />
          <div className="note-actions">
          {mode === 'edit' && content && (
            <>
              <button
                type="button"
                className="icon-button"
                onClick={() => picker.current?.click()}
                title="画像を挿入(エディタにドロップ・貼り付けでも入れられます)"
              >
                画像
              </button>
              <input
                ref={picker}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  editorApi.current?.insertFiles(files);
                }}
              />
            </>
          )}
          <div className="mode-switch" role="group" aria-label="表示">
            <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')} title="編集(⌘E で切り替え)">
              編集
            </button>
            <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')} title="閲覧(⌘E で切り替え)">
              閲覧
            </button>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={print}
            disabled={!content || printing !== null}
            title="印刷(⌘P)。編集中でも整形した表示を印刷します。PDF への保存は印刷画面から"
          >
            印刷
          </button>
          <button
            type="button"
            className="icon-button danger"
            onClick={trash}
            disabled={auth.status !== 'signed-in'}
            title={auth.status === 'signed-in' ? 'ゴミ箱へ移す' : 'サインインすると削除できます'}
            aria-label="ゴミ箱へ移す"
          >
            削除
          </button>
          </div>
        </div>
        <p className="note-meta">
          <span>{entry.path}</span>
          <SaveBadge state={saveState} dirty={dirty} signedIn={auth.status === 'signed-in'} />
        </p>
      </header>

      {saveState?.kind === 'conflict' && (
        <div className="notice" role="alert">
          <p>
            このノートは、ここで編集している間に別の場所(デスクトップ版 Obsidian や別の端末)で変更されました。
            保存を止めています。
          </p>
          <div className="row">
            <button type="button" onClick={overwrite}>
              こちらの内容で上書き保存
            </button>
            <button type="button" onClick={discard}>
              こちらの編集を捨てて Drive の版を読み込む
            </button>
          </div>
        </div>
      )}
      {fetchError && <p className="error">{fetchError}</p>}
      {insertNotice && (
        <p className="error insert-notice">
          {insertNotice}
          <button type="button" className="dismiss" onClick={() => setInsertNotice(null)} aria-label="閉じる">
            ×
          </button>
        </p>
      )}

      {content ? (
        <Suspense fallback={<p className="empty">読み込み中…</p>}>
          {/* 閲覧中もエディタは隠して残す(取り消しの履歴を保つ)。ノートを切り替えたら作り直す */}
          <div hidden={mode !== 'edit'} className="note-editor">
            <Editor
              key={id}
              text={content.text}
              fetchedAt={content.fetchedAt}
              onChange={onChange}
              onSaveNow={onSaveNow}
              onInsertFiles={onInsertFiles}
              onInsertEntry={onInsertEntry}
              vaultId={entry.vaultId}
              notePath={entry.path}
              apiRef={editorApi}
            />
          </div>
          {(mode === 'preview' || printing) && (
            // 編集中に印刷するときは、画面には出さず印刷にだけ出す
            <div ref={printRoot} className={mode === 'preview' ? undefined : 'print-only'}>
              <Preview
                text={content.text}
                path={entry.path}
                vaultId={entry.vaultId}
                onNavigate={onNavigate}
                onSearch={props.onSearch}
                eagerImages={printing !== null}
              />
            </div>
          )}
        </Suspense>
      ) : (
        <p className="empty">
          {auth.status === 'signed-in' ? '本文を取得中…' : '本文はまだ取り込まれていません。サインインすると取得します。'}
        </p>
      )}
    </article>
  );
}

/** 題名。クリックすると名前を変えられる(Enter で確定、Esc で取り消し) */
function NoteTitle(props: { entry: Entry; canRename: boolean; startEditing: boolean }) {
  const { entry } = props;
  const [editing, setEditing] = useState(props.startEditing && props.canRename);
  const [value, setValue] = useState(displayName(entry));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Esc で閉じたときに、続いて起きる blur で確定しないようにする
  const cancelled = useRef(false);

  const start = () => {
    if (!props.canRename) return;
    setValue(displayName(entry));
    setError(null);
    cancelled.current = false;
    setEditing(true);
  };
  const commit = () => {
    if (busy || cancelled.current) return;
    if (value.trim() === displayName(entry)) {
      setEditing(false);
      return;
    }
    setBusy(true);
    const oldTitle = displayName(entry);
    const newTitle = value.trim();
    ensureFreshToken()
      .then(() => renameNote(driveClient(), entry.id, newTitle))
      .then(async () => {
        setEditing(false);
        // テンプレートのままの題名(プロパティの title と最初の見出し)も新しい名前にする
        const content = await db.contents.get(entry.id);
        const text = content && retitle(content.text, oldTitle, newTitle);
        if (text) await saver.replace(entry.id, text);
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  if (!editing) {
    return (
      <h1
        className={props.canRename ? 'note-title renamable' : 'note-title'}
        onClick={start}
        title={props.canRename ? 'クリックして名前を変更' : undefined}
      >
        {displayName(entry)}
      </h1>
    );
  }
  return (
    <div className="title-edit">
      <input
        className="title-input"
        value={value}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        disabled={busy}
        aria-label="ノートの名前"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit();
          if (e.key === 'Escape') {
            cancelled.current = true;
            setEditing(false);
          }
        }}
        onBlur={commit}
      />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function SaveBadge(props: { state: SaveState | undefined; dirty: boolean; signedIn: boolean }) {
  const { state } = props;
  const [label, tone] = ((): [string, string] => {
    switch (state?.kind) {
      case 'saving':
        return ['保存中…', 'busy'];
      case 'pending':
        return ['未保存', 'busy'];
      case 'waiting':
        return ['未保存(サインインすると保存します)', 'warn'];
      case 'error':
        return ['保存に失敗 — しばらくして再試行します', 'error'];
      case 'conflict':
        return ['競合のため保存を停止中', 'error'];
      case 'saved':
        return [`保存済み ${new Date(state.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`, 'ok'];
      default:
        if (props.dirty) return [props.signedIn ? '未保存' : '未保存(サインインすると保存します)', 'warn'];
        return ['', 'ok'];
    }
  })();
  if (!label) return null;
  return (
    <span className={`save-badge ${tone}`} title={state?.kind === 'error' ? state.message : undefined}>
      {label}
    </span>
  );
}
