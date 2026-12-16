/**
 * 認証の状態を React から購読できるようにする。
 */
import { useSyncExternalStore } from 'react';
import { Auth } from '../auth';
import { DriveClient } from '../drive';
import { clearVaultCache, countUnsynced } from '../vault/db';

export type AuthStatus = 'no-client-id' | 'loading' | 'signed-out' | 'signed-in';

export interface AuthState {
  status: AuthStatus;
  error: string | null;
}

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
const auth = clientId ? new Auth(clientId) : null;

let state: AuthState = { status: auth ? 'loading' : 'no-client-id', error: null };
const listeners = new Set<() => void>();

function set(next: Partial<AuthState>): void {
  const merged = { ...state, ...next };
  if (merged.status === state.status && merged.error === state.error) return;
  state = merged;
  for (const l of listeners) l();
}

const signedIn = () => (auth !== null && auth.expiresInSec() > 0 ? 'signed-in' : 'signed-out');

if (auth) {
  auth.init().then(
    () => set({ status: signedIn() }),
    (e: unknown) => set({ status: 'signed-out', error: errorText(e) }),
  );
  // トークンが切れたら「未サインイン」に戻す
  setInterval(() => {
    if (state.status === 'signed-in' || state.status === 'signed-out') set({ status: signedIn() });
  }, 30_000);
}

/** React の外から今の状態を見る */
export function authStatus(): AuthStatus {
  return state.status === 'signed-in' && signedIn() === 'signed-in' ? 'signed-in' : state.status === 'signed-in' ? 'signed-out' : state.status;
}

export function useAuth(): AuthState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** ボタンのクリックの中から(await を挟まずに)呼ぶ */
export function signIn(): Promise<void> {
  if (!auth) return Promise.reject(new Error('VITE_GOOGLE_CLIENT_ID がありません'));
  return auth.request('').then(
    () => set({ status: 'signed-in', error: null }),
    (e: unknown) => {
      set({ status: signedIn(), error: errorText(e) });
      throw e;
    },
  );
}

/** サインアウトで消す、この端末のブラウザに残した表示の記録 */
const LOCAL_KEYS = ['drivault.selectedNote', 'drivault.recentNotes', 'drivault.expandedFolders'];

/**
 * サインアウトし、この端末に残したノートのキャッシュを消す(共用の PC で他の人に読まれないように)。
 * Drive にまだ届いていない編集・画像があれば、消してよいか確かめる。やめたら false。
 * 消したあとは、メモリ上の状態(検索の索引・画像の表示など)も残さないよう読み込み直す。
 */
export async function signOut(): Promise<boolean> {
  const { edits, uploads } = await countUnsynced();
  if (edits || uploads) {
    const what = [edits && `保存していない編集 ${edits} 件`, uploads && `送信待ちの画像 ${uploads} 件`].filter(Boolean).join('と、');
    const ok = confirm(
      `Drive にまだ届いていない${what}があります。サインアウトすると、この端末から消えて失われます。\n\n` +
        'サインアウトしますか?(保存が終わるのを待つなら「キャンセル」)',
    );
    if (!ok) return false;
  }
  auth?.signOut();
  set({ status: 'signed-out', error: null });
  try {
    await clearVaultCache();
  } finally {
    for (const key of LOCAL_KEYS) localStorage.removeItem(key);
    location.reload();
  }
  return true;
}

/** トークンが切れかけていれば、クリックの中で取り直す */
export function ensureFreshToken(): Promise<void> {
  return auth?.needsRefresh() ? signIn() : Promise.resolve();
}

export function driveClient(): DriveClient {
  const a = auth;
  if (!a) throw new Error('VITE_GOOGLE_CLIENT_ID がありません');
  return new DriveClient(() => a.accessToken());
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
