import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { db, getVaultSetting, type Entry } from '../vault/db';
import { expandNoteName, initTemplate, INIT_NAME } from '../vault/folder-config';
import { createFolder, createNote, createNoteWithText, descendantIds, moveEntry, trashFolder, trashNote } from '../vault/notes';
import { displayName } from '../vault/tree';
import { pollChanges, syncVault, type SyncProgress } from '../vault/sync';
import { authStatus, driveClient, ensureFreshToken, errorText, signIn, signOut, useAuth } from './auth-store';
import { FileTree } from './FileTree';
import { folderConfigFor } from './folder-settings';
import { NoteView } from './NoteView';
import { QuickSwitcher } from './QuickSwitcher';
import { SearchPanel } from './SearchPanel';
import { saver } from './saver-store';
import { SettingsDialog } from './SettingsDialog';
import { uploader, useUploadStatus } from './upload-store';
import { VaultSetup } from './VaultSetup';

const SELECTED_KEY = 'drivault.selectedNote';
const RECENT_KEY = 'drivault.recentNotes';
const RECENT_MAX = 20;
/** 他の端末の変更を確かめる間隔 */
const POLL_INTERVAL_MS = 30_000;
/** フォーカスが戻ったときの確認は、前回からこれ以上空いているときだけ */
const FOCUS_MIN_GAP_MS = 5_000;

function loadSelected(): string | null {
  try {
    return localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

function loadRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function App() {
  const auth = useAuth();
  // undefined: 読み込み中、null: Vault 未設定
  const vault = useLiveQuery(getVaultSetting, [], undefined);
  const [choosingVault, setChoosingVault] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [selected, setSelected] = useState<string | null>(loadSelected);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const syncing = progress?.phase === 'listing' || progress?.phase === 'fetching';

  // 作った直後で、題名を入力してもらうノート
  const [justCreated, setJustCreated] = useState<string | null>(null);

  // 最近開いたノート(クイックスイッチャーで使う)
  const [recent, setRecent] = useState<string[]>(loadRecent);

  const select = useCallback((id: string | null) => {
    setSelected(id);
    if (id) {
      setRecent((r) => {
        const next = [id, ...r.filter((x) => x !== id)].slice(0, RECENT_MAX);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          /* 覚えておけなくても動作には関係ない */
        }
        return next;
      });
    }
    try {
      if (id) localStorage.setItem(SELECTED_KEY, id);
      else localStorage.removeItem(SELECTED_KEY);
    } catch {
      /* 覚えておけなくても動作には関係ない */
    }
  }, []);

  // サイドバー(ファイル/検索)とクイックスイッチャー
  const [sidebarTab, setSidebarTab] = useState<'files' | 'search'>('files');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocus, setSearchFocus] = useState(0);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const openSearch = useCallback((query?: string) => {
    setSidebarTab('search');
    if (query !== undefined) setSearchQuery(query);
    setSearchFocus((n) => n + 1);
  }, []);

  // ⌘O: クイックスイッチャー、⌘⇧F: 検索(Obsidian と同じ)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'o' && !e.shiftKey) {
        e.preventDefault();
        setSwitcherOpen(true);
      } else if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  /**
   * full: Vault 全体の一覧を取り直す(「同期」ボタン)
   * changes: 前回からの変更だけを取り込む(サインイン時・30 秒ごと・フォーカス時)
   * 同時には 1 つだけ実行する
   */
  const busy = useRef(false);
  const lastRun = useRef(0);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const runSync = useCallback((folderId: string, mode: 'full' | 'changes') => {
    if (busy.current) return;
    busy.current = true;
    lastRun.current = Date.now();
    const client = driveClient();
    const job =
      mode === 'full'
        ? syncVault(client, folderId, {
            priority: new Set(selectedRef.current ? [selectedRef.current] : []),
            onProgress: setProgress,
          })
        : pollChanges(client, folderId, setProgress).then(() =>
            setProgress({ phase: 'done', fetched: 0, failed: 0, at: Date.now() }),
          );
    job
      .then(() => setSyncError(null))
      .catch((e: unknown) => {
        setProgress(null);
        setSyncError(errorText(e));
      })
      .finally(() => {
        busy.current = false;
      });
  }, []);

  // 未保存のノートの数(前回のセッションで保存しきれなかったものも含む)
  const unsaved = useLiveQuery(() => db.contents.where('dirty').equals(1).count(), [], 0);

  // サインインしたら、保存しきれていない編集の保存と、画像のアップロードを再開する
  useEffect(() => {
    if (auth.status === 'signed-in') {
      void saver.resumeAll();
      uploader.kick();
    }
  }, [auth.status]);

  // アップロード待ちの画像の数と、送っている状態
  const pendingUploads = useLiveQuery(() => db.uploads.count(), [], 0);
  const uploadStatus = useUploadStatus();

  // エディタの外にファイルを落としても、ブラウザがファイルを開いて画面が切り替わらないようにする
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
    };
  }, []);

  // サインイン中は、変更をすぐ・30 秒ごと・タブにフォーカスが戻ったときに取り込む
  const folderId = vault?.folderId;
  useEffect(() => {
    if (auth.status !== 'signed-in' || !folderId) return;
    const poll = () => {
      if (authStatus() === 'signed-in' && document.visibilityState === 'visible') runSync(folderId, 'changes');
    };
    const onFocus = () => {
      if (Date.now() - lastRun.current > FOCUS_MIN_GAP_MS) poll();
    };
    poll();
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [auth.status, folderId, runSync]);

  const onSyncClick = () => {
    if (!vault || syncing) return;
    // トークンの取り直しはクリックの中で行う(ポップアップがブロックされないように)
    ensureFreshToken().then(
      () => runSync(vault.folderId, 'full'),
      (e: unknown) => setSyncError(errorText(e)),
    );
  };

  const [creating, setCreating] = useState(false);
  /**
   * テンプレートつきのノートを作って開く。parentId を省くと Vault の直下。
   * name を指定しなければ「無題」で作り、題名の入力欄を開く。
   */
  /** フォルダの設定(__init__.md)を開く。無ければ、今の設定をコメントで書いたものを作る */
  const openFolderSettings = (folderId: string) => {
    if (!vault) return;
    void (async () => {
      const existing = (await db.entries.where('parentId').equals(folderId).toArray()).find(
        (e) => e.vaultId === vault.folderId && e.name === INIT_NAME,
      );
      if (existing) {
        select(existing.id);
        return;
      }
      if (authStatus() !== 'signed-in') {
        setSyncError('フォルダの設定を作れません — サインインしてください');
        return;
      }
      const label = folderId === vault.folderId ? 'Vault 全体' : `「${(await db.entries.get(folderId))?.name ?? ''}」フォルダ`;
      const text = initTemplate(await folderConfigFor(vault.folderId, folderId), label);
      await ensureFreshToken();
      select(await createNoteWithText(driveClient(), vault.folderId, folderId, INIT_NAME, text));
    })().catch((e: unknown) => setSyncError(`フォルダの設定を作れません — ${errorText(e)}`));
  };

  const createAndOpen = (name?: string, parentId?: string) => {
    if (!vault || creating) return;
    setCreating(true);
    ensureFreshToken()
      .then(async () => {
        // 名前とタグは、作る場所のフォルダの設定(__init__.md)から
        const folder = parentId ?? vault.folderId;
        const config = await folderConfigFor(vault.folderId, folder);
        const now = new Date();
        const base = name?.trim() || expandNoteName(config.newNoteName, now);
        return createNote(driveClient(), vault.folderId, folder, base, now, config.tags);
      })
      .then((id) => {
        setJustCreated(name ? null : id);
        select(id);
      })
      .catch((e: unknown) => setSyncError(`ノートを作れませんでした — ${errorText(e)}`))
      .finally(() => setCreating(false));
  };

  const moveTo = (id: string, parentId: string) => {
    ensureFreshToken()
      .then(() => moveEntry(driveClient(), id, parentId))
      .catch((e: unknown) => setSyncError(`移動できませんでした — ${errorText(e)}`));
  };

  const createFolderIn = async (parentId: string, name: string): Promise<void> => {
    if (!vault) return;
    await ensureFreshToken();
    await createFolder(driveClient(), vault.folderId, parentId, name);
  };

  /** ファイル・フォルダを確認のうえ Drive のゴミ箱へ移す */
  const trashEntry = (entry: Entry) => {
    // トークンの取り直し(ポップアップ)はクリックの中で先に済ませる
    ensureFreshToken()
      .then(async () => {
        const ids = entry.kind === 'folder' ? await descendantIds(entry.id) : [entry.id];
        const inside = entry.kind === 'folder' ? await db.entries.bulkGet(ids.slice(1)) : [];
        const count = (k: Entry['kind']) => inside.filter((e) => e?.kind === k).length;
        const dirty = (await db.contents.bulkGet(ids)).filter((c) => c?.dirty === 1).length;

        const what =
          entry.kind === 'folder'
            ? `フォルダ「${entry.name}」と、中のノート ${count('note')} 件・その他のファイル ${count('file')} 件・フォルダ ${count('folder')} 件`
            : `「${entry.kind === 'note' ? displayName(entry) : entry.name}」`;
        const warning = dirty ? `\n\nDrive にまだ保存していない編集が ${dirty} 件あります。それも失われます。` : '';
        if (!confirm(`${what}を Drive のゴミ箱へ移します(30 日間は Drive から戻せます)。${warning}`)) return;

        const removed = entry.kind === 'folder' ? await trashFolder(driveClient(), entry.id) : (await trashNote(driveClient(), entry.id), ids);
        for (const id of removed) saver.forget(id);
        if (selectedRef.current && removed.includes(selectedRef.current)) select(null);
      })
      .catch((e: unknown) => setSyncError(`削除できませんでした — ${errorText(e)}`));
  };

  const showSetup = vault === null || choosingVault;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Drivault</span>
        {vault && (
          <button type="button" className="vault-name" onClick={() => setChoosingVault(true)} title="Vault を変更">
            {vault.name}
          </button>
        )}
        <span className="sync-status" role="status">
          {syncError ? (
            <span className="error">
              {/^(ノートを作れません|移動できません|削除できません|フォルダの設定を作れません)/.test(syncError) ? syncError : `同期に失敗: ${syncError}`}
              <button type="button" className="dismiss" onClick={() => setSyncError(null)} aria-label="閉じる">
                ×
              </button>
            </span>
          ) : (
            syncText(progress)
          )}
        </span>
        {pendingUploads > 0 && (
          <span
            className={uploadStatus.error ? 'uploading error' : 'uploading'}
            title={uploadStatus.error ?? 'ノートには先にリンクを書いています。ブラウザ内に保存済みなので、閉じても消えません'}
          >
            {uploadStatus.error
              ? `画像 ${pendingUploads} 件を送れません`
              : uploadStatus.waiting
                ? `画像 ${pendingUploads} 件がアップロード待ち(サインインが必要)`
                : `画像をアップロード中… 残り ${pendingUploads} 件`}
            {uploadStatus.error && (
              <>
                <button type="button" className="link-button" onClick={() => uploader.kick()}>
                  再試行
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    if (confirm(`アップロードできない画像を取り消します(ノートのリンクは残ります)。\n\n${uploadStatus.error}`)) {
                      void uploader.discardFirst();
                    }
                  }}
                >
                  取り消す
                </button>
              </>
            )}
          </span>
        )}
        {unsaved > 0 && (
          <span className="unsaved" title="Drive にまだ保存していないノート。ブラウザ内には保存済みなので、閉じても消えません">
            未保存 {unsaved} 件
          </span>
        )}
        <span className="spacer" />
        <button type="button" onClick={() => setShowSettings(true)} title="設定">
          設定
        </button>
        {vault && auth.status === 'signed-in' && (
          <button type="button" onClick={onSyncClick} disabled={syncing}>
            {syncing ? '同期中…' : '同期'}
          </button>
        )}
        <AuthButton />
      </header>

      <div className="workspace">
        {showSetup ? (
          <main className="content">
            <VaultSetup
              current={vault ?? null}
              onDone={() => setChoosingVault(false)}
              onCancel={vault ? () => setChoosingVault(false) : null}
            />
          </main>
        ) : vault ? (
          <>
            <aside className="sidebar">
              <div className="sidebar-actions">
                <button
                  type="button"
                  onClick={() => createAndOpen()}
                  disabled={auth.status !== 'signed-in' || creating}
                  title={auth.status === 'signed-in' ? 'Vault の直下に新しいノートを作る' : 'サインインすると作れます'}
                >
                  ＋ 新規ノート
                </button>
              </div>
              <div className="sidebar-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={sidebarTab === 'files'} onClick={() => setSidebarTab('files')}>
                  ファイル
                </button>
                <button type="button" role="tab" aria-selected={sidebarTab === 'search'} onClick={() => openSearch()} title="検索(⌘⇧F)">
                  検索
                </button>
                <button type="button" className="switcher-button" onClick={() => setSwitcherOpen(true)} title="ノートを開く(⌘O)">
                  ⌘O
                </button>
              </div>
              {sidebarTab === 'files' ? (
                <FileTree
                  vaultId={vault.folderId}
                  selected={selected}
                  onSelect={select}
                  canEdit={auth.status === 'signed-in'}
                  onCreateIn={(parentId) => createAndOpen(undefined, parentId)}
                  onOpenSettings={openFolderSettings}
                  onCreateFolder={createFolderIn}
                  onTrash={trashEntry}
                  onMove={moveTo}
                />
              ) : (
                <SearchPanel
                  vaultId={vault.folderId}
                  query={searchQuery}
                  onQueryChange={setSearchQuery}
                  selected={selected}
                  onOpen={select}
                  focusSignal={searchFocus}
                />
              )}
            </aside>
            <main className="content">
              {selected ? (
                <NoteView
                  key={selected}
                  id={selected}
                  onNavigate={select}
                  onTrashed={() => select(null)}
                  onSearch={openSearch}
                  renameOnOpen={justCreated === selected}
                />
              ) : <p className="empty">左のツリーからノートを選んでください。</p>}
            </main>
          </>
        ) : null}
      </div>

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
      {switcherOpen && vault && (
        <QuickSwitcher
          vaultId={vault.folderId}
          recent={recent}
          onOpen={select}
          onCreate={auth.status === 'signed-in' ? (name) => createAndOpen(name) : null}
          onClose={() => setSwitcherOpen(false)}
        />
      )}
    </div>
  );
}

function AuthButton() {
  const auth = useAuth();
  switch (auth.status) {
    case 'no-client-id':
      return <span className="error">.env.local に VITE_GOOGLE_CLIENT_ID がありません</span>;
    case 'loading':
      return null;
    case 'signed-in':
      return (
        <button
          type="button"
          className="secondary"
          onClick={() => void signOut()}
          title="サインアウトし、この端末に残したノートを消します(次にサインインしたら Drive から取り直します)"
        >
          サインアウト
        </button>
      );
    case 'signed-out':
      return (
        <>
          {auth.error && <span className="error">{auth.error}</span>}
          <button type="button" className="primary" onClick={() => void signIn().catch(() => {})}>
            Google でサインイン
          </button>
        </>
      );
  }
}

function syncText(p: SyncProgress | null): string {
  if (!p) return '';
  switch (p.phase) {
    case 'listing':
      return '一覧を取得中…';
    case 'fetching':
      return `本文を取得中 ${p.done} / ${p.total}`;
    case 'done': {
      const time = new Date(p.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      return `同期済み ${time}${p.fetched ? `(${p.fetched} 件取得)` : ''}${p.failed ? `、失敗 ${p.failed} 件` : ''}`;
    }
  }
}
