import './spike.css';
import { Auth } from '../auth';
import { DriveClient, FOLDER_MIME, type AuthMode } from '../drive';
import {
  benchChanges,
  benchFetch,
  benchList,
  benchWrite,
  generateDummies,
  Recorder,
  trashBench,
  type BenchResult,
  type VaultEntry,
} from './bench';
import { TABLE_HEADERS, toMarkdown, toRows } from './report';

const FOLDER_KEY = 'drivault.spike.folderId';

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} がありません`);
  return el as T;
};

const ui = {
  signin: $<HTMLButtonElement>('signin'),
  signout: $<HTMLButtonElement>('signout'),
  authStatus: $('auth-status'),
  folder: $<HTMLInputElement>('folder'),
  checkFolder: $<HTMLButtonElement>('check-folder'),
  folderStatus: $('folder-status'),
  concurrency: $<HTMLSelectElement>('concurrency'),
  repeat: $<HTMLSelectElement>('repeat'),
  authMode: $<HTMLSelectElement>('auth-mode'),
  dummyCount: $<HTMLSelectElement>('dummy-count'),
  dummyConcurrency: $<HTMLSelectElement>('dummy-concurrency'),
  results: $<HTMLTableElement>('results'),
  progress: $('progress'),
  log: $('log'),
  copy: $<HTMLButtonElement>('copy'),
  clear: $<HTMLButtonElement>('clear'),
};

const results: BenchResult[] = [];
let entries: VaultEntry[] | null = null;
let busy = false;

// ---- 表示 ----

function log(message: string): void {
  const time = new Date().toLocaleTimeString('ja-JP');
  ui.log.textContent = `[${time}] ${message}\n${ui.log.textContent ?? ''}`;
}

function progress(label: string) {
  return (done: number, total: number) => {
    ui.progress.textContent = `${label}: ${done} / ${total}`;
  };
}

function renderResults(): void {
  const thead = ui.results.tHead as HTMLTableSectionElement;
  thead.replaceChildren(row(TABLE_HEADERS, 'th'));
  const tbody = ui.results.tBodies[0] as HTMLTableSectionElement;
  tbody.replaceChildren(...results.flatMap(toRows).map((cells) => row(cells, 'td')));
}

function row(cells: readonly string[], tag: 'th' | 'td'): HTMLTableRowElement {
  const tr = document.createElement('tr');
  for (const text of cells) {
    const cell = document.createElement(tag);
    cell.textContent = text;
    tr.append(cell);
  }
  return tr;
}

function refreshAuth(): void {
  const signedIn = auth !== null && auth.expiresInSec() > 0;
  ui.authStatus.textContent = signedIn ? `サインイン済み(トークン残り ${Math.floor(auth!.expiresInSec() / 60)} 分)` : '未サインイン';
  ui.signout.disabled = !signedIn;
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-needs-auth], #check-folder')) {
    b.disabled = !signedIn || busy;
  }
  ui.signin.disabled = auth === null || busy;
}

// ---- 認証 ----

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
let auth: Auth | null = null;

if (!clientId) {
  ui.authStatus.textContent = '.env.local に VITE_GOOGLE_CLIENT_ID がありません';
} else {
  const a = new Auth(clientId);
  a.init().then(
    () => {
      auth = a;
      refreshAuth();
    },
    (e: unknown) => log(errorText(e)),
  );
}
setInterval(refreshAuth, 30_000);
refreshAuth();

ui.signin.addEventListener('click', () => {
  // ポップアップがブロックされないよう、クリックの中で(await を挟まず)要求する
  auth?.request('').then(
    () => {
      log('サインインしました');
      refreshAuth();
    },
    (e: unknown) => log(errorText(e)),
  );
});

ui.signout.addEventListener('click', () => {
  auth?.signOut();
  entries = null;
  log('サインアウトしました');
  refreshAuth();
});

// ---- フォルダ ID ----

try {
  ui.folder.value = localStorage.getItem(FOLDER_KEY) ?? import.meta.env.VITE_TEST_VAULT_FOLDER_ID ?? '';
} catch {
  ui.folder.value = import.meta.env.VITE_TEST_VAULT_FOLDER_ID ?? '';
}

/** URL を貼られても ID だけを取り出す */
function folderId(): string {
  const raw = ui.folder.value.trim();
  return raw.match(/folders\/([\w-]+)/)?.[1] ?? raw;
}

ui.folder.addEventListener('change', () => {
  ui.folder.value = folderId();
  entries = null;
  try {
    localStorage.setItem(FOLDER_KEY, ui.folder.value);
  } catch {
    /* 保存できなくても動作には関係ない */
  }
});

// ---- 計測の実行 ----

const MODE_LABELS: Record<AuthMode, string> = { header: 'ヘッダ', query: 'URL' };

/** 画面で選んだトークンの渡し方。比較セットの実行中だけ上書きする */
let modeOverride: AuthMode | null = null;
const currentMode = (): AuthMode => modeOverride ?? (ui.authMode.value === 'query' ? 'query' : 'header');

function client(rec?: Recorder): DriveClient {
  const a = auth;
  if (!a) throw new Error('認証の準備ができていません');
  return new DriveClient(() => a.accessToken(), rec?.push, currentMode());
}

/**
 * ボタンの処理を包む。トークンが切れかけていればクリックの中で取り直してから実行する。
 */
function action(button: HTMLButtonElement, label: string, run: () => Promise<void>): void {
  button.addEventListener('click', () => {
    if (busy || !auth) return;
    const ready = auth.needsRefresh() ? auth.request('') : Promise.resolve();
    busy = true;
    refreshAuth();
    log(`${label}: 開始`);
    ready
      .then(run)
      .then(
        () => log(`${label}: 完了`),
        (e: unknown) => log(`${label}: 失敗 — ${errorText(e)}`),
      )
      .finally(() => {
        busy = false;
        ui.progress.textContent = '';
        refreshAuth();
      });
  });
}

function requireFolder(): string {
  const id = folderId();
  if (!id) throw new Error('Vault のフォルダ ID を入れてください');
  return id;
}

function add(result: BenchResult): void {
  results.push({ ...result, params: `${result.params}・${MODE_LABELS[currentMode()]}` });
  renderResults();
}

async function runList(): Promise<VaultEntry[]> {
  const rec = new Recorder();
  ui.progress.textContent = '一覧取得中…';
  const r = await benchList(client(rec), rec, requireFolder(), Number(ui.concurrency.value));
  add(r.result);
  entries = r.entries;
  return r.entries;
}

async function runFetch(concurrency: number): Promise<void> {
  const list = entries ?? (await runList());
  const rec = new Recorder();
  add(await benchFetch(client(rec), rec, list, concurrency, progress(`本文取得(並列 ${concurrency})`)));
}

async function runWrite(): Promise<void> {
  const rec = new Recorder();
  add(await benchWrite(client(rec), rec, requireFolder(), Number(ui.repeat.value), progress('保存')));
  entries = null; // _bench が増えたかもしれないので一覧を取り直す
}

async function runChanges(): Promise<void> {
  const rec = new Recorder();
  add(await benchChanges(client(rec), rec, Number(ui.repeat.value), progress('差分確認')));
}

ui.checkFolder.addEventListener('click', () => {
  const id = folderId();
  if (!id || !auth) return;
  const ready = auth.needsRefresh() ? auth.request('') : Promise.resolve();
  ready
    .then(() => client().getMetadata(id))
    .then(
      (f) => {
        ui.folderStatus.textContent =
          f.mimeType === FOLDER_MIME ? `フォルダ「${f.name}」を使います` : `「${f.name}」はフォルダではありません`;
      },
      (e: unknown) => {
        ui.folderStatus.textContent = `確認できませんでした — ${errorText(e)}`;
      },
    );
});

action($('run-list'), '一覧取得', async () => {
  await runList();
});
action($('run-fetch'), '本文取得', () => runFetch(Number(ui.concurrency.value)));
action($('run-write'), '保存', runWrite);
action($('run-changes'), '差分確認', runChanges);

action($('run-standard'), '標準セット', async () => {
  await runList();
  for (const c of [1, 4, 8, 16]) {
    await runFetch(c);
  }
  await runWrite();
  await runChanges();
});

action($('run-compare'), 'ヘッダ / URL 比較', async () => {
  const concurrency = Number(ui.concurrency.value);
  try {
    // 先に実行した方が接続の準備で不利にならないよう、交互に 2 回ずつ
    for (const mode of ['header', 'query', 'header', 'query'] as const) {
      modeOverride = mode;
      entries = null;
      await runList();
      await runFetch(concurrency);
    }
  } finally {
    modeOverride = null;
  }
});

action($('run-generate'), 'ダミー生成', async () => {
  const count = Number(ui.dummyCount.value);
  const rec = new Recorder();
  add(
    await generateDummies(
      client(rec),
      rec,
      requireFolder(),
      count,
      Number(ui.dummyConcurrency.value),
      progress(`ダミー生成(${count} 件)`),
    ),
  );
  entries = null;
});

action($('run-trash'), '_bench をゴミ箱へ', async () => {
  if (!confirm('Vault 直下の _bench フォルダ(ダミーノートと保存テスト用のファイル)をゴミ箱へ移します。よろしいですか?')) {
    return;
  }
  const moved = await trashBench(client(), requireFolder());
  log(moved ? '_bench をゴミ箱へ移しました(Drive のゴミ箱から戻せます)' : '_bench はありませんでした');
  entries = null;
});

ui.copy.addEventListener('click', () => {
  const header = `## Drivault 計測結果(${new Date().toLocaleString('ja-JP')}、${navigator.userAgent})`;
  navigator.clipboard.writeText(toMarkdown(results, header)).then(
    () => log('結果を Markdown でコピーしました'),
    (e: unknown) => log(`コピーできませんでした — ${errorText(e)}`),
  );
});

ui.clear.addEventListener('click', () => {
  results.length = 0;
  renderResults();
});

renderResults();

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
