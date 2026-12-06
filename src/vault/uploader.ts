/**
 * 画像などの添付ファイルを Drive へ送る係。
 *
 * - 入れたファイルはまずローカル DB(uploads・uploadData)に入る。ノートには先にリンクを書き、表示もそこから行う
 * - 古いものから 1 つずつ送る。置き場所のフォルダが無ければ作る
 * - 送れたら、ローカルの一覧(entries)と画像のキャッシュ(blobs)に入れ、待ちから消す
 * - 失敗したら RETRY_MS 後にやり直す。未サインインなら「待機」にして、サインイン後の kick() で再開する
 */
import { FOLDER_MIME, type DriveClient } from '../drive';
import { db, type PendingUpload } from './db';
import { toEntry } from './plan';

const RETRY_MS = 15_000;

export type UploaderClient = Pick<DriveClient, 'uploadFile' | 'createFolder' | 'findChild'>;

export interface UploadStatus {
  /** 送っている最中のファイル名 */
  current: string | null;
  /** サインインを待っている */
  waiting: boolean;
  /** 最後の失敗(次に成功したら消える) */
  error: string | null;
}

export interface NewUpload {
  vaultId: string;
  folderPath: string;
  name: string;
  mimeType: string;
  data: ArrayBuffer;
}

export class Uploader {
  private st: UploadStatus = { current: null, waiting: false, error: null };
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    /** サインインしていなければ null */
    private readonly getClient: () => UploaderClient | null,
    private readonly retryMs = RETRY_MS,
  ) {}

  /** 待ちに入れて、送り始める。付けたローカル ID を返す */
  async enqueue(items: readonly NewUpload[]): Promise<string[]> {
    const now = Date.now();
    const rows = items.map((it, i) => ({
      meta: {
        id: crypto.randomUUID(),
        vaultId: it.vaultId,
        folderPath: it.folderPath,
        name: it.name,
        mimeType: it.mimeType,
        size: it.data.byteLength,
        // 同じ時刻に入れたものも、入れた順に送る
        createdAt: now + i / 1000,
      } satisfies PendingUpload,
      data: it.data,
    }));
    await db.transaction('rw', db.uploads, db.uploadData, async () => {
      await db.uploads.bulkPut(rows.map((r) => r.meta));
      await db.uploadData.bulkPut(rows.map((r) => ({ id: r.meta.id, data: r.data })));
    });
    this.kick();
    return rows.map((r) => r.meta.id);
  }

  /** 送り始める(起動時・サインイン時・やり直し) */
  kick(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running) void this.run();
  }

  /** いちばん古い待ちを、送らずに捨てる(失敗し続けるときの逃げ道) */
  async discardFirst(): Promise<void> {
    const first = await db.uploads.orderBy('createdAt').first();
    if (!first) return;
    await db.transaction('rw', db.uploads, db.uploadData, async () => {
      await db.uploads.delete(first.id);
      await db.uploadData.delete(first.id);
    });
    this.set({ error: null });
    this.kick();
  }

  status(): UploadStatus {
    return this.st;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 送れるものがすべて終わるまで待つ(テスト用) */
  async idle(): Promise<void> {
    while (this.running) await new Promise((r) => setTimeout(r, 5));
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      for (;;) {
        const next = await db.uploads.orderBy('createdAt').first();
        if (!next) {
          this.set({ current: null, waiting: false });
          return;
        }
        const client = this.getClient();
        if (!client) {
          this.set({ current: null, waiting: true });
          return;
        }
        this.set({ current: next.name, waiting: false });
        try {
          await this.uploadOne(client, next);
          this.set({ error: null });
        } catch (e) {
          this.set({ current: null, error: `「${next.name}」を送れませんでした — ${e instanceof Error ? e.message : String(e)}` });
          this.timer = setTimeout(() => this.kick(), this.retryMs);
          return;
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async uploadOne(client: UploaderClient, u: PendingUpload): Promise<void> {
    const stored = await db.uploadData.get(u.id);
    if (!stored) {
      // 中身が無ければ送れないので捨てる
      await db.uploads.delete(u.id);
      return;
    }
    const parentId = await ensureFolder(client, u.vaultId, u.folderPath);
    const file = await client.uploadFile(u.name, parentId, new Blob([stored.data], { type: u.mimeType }), u.mimeType);
    const entry = toEntry({ ...file, path: u.folderPath ? `${u.folderPath}/${file.name}` : file.name }, u.vaultId);
    await db.transaction('rw', [db.entries, db.blobs, db.uploads, db.uploadData], async () => {
      await db.entries.put(entry);
      await db.blobs.put({
        id: entry.id,
        revision: entry.revision ?? '',
        mimeType: u.mimeType,
        data: stored.data,
        size: u.size,
        usedAt: Date.now(),
      });
      await db.uploads.delete(u.id);
      await db.uploadData.delete(u.id);
    });
  }

  private set(next: Partial<UploadStatus>): void {
    this.st = { ...this.st, ...next };
    for (const l of this.listeners) l();
  }
}

/**
 * Vault 内のフォルダ(パス)の ID。途中のフォルダが無ければ作る。
 * ほかの端末で作られてまだ取り込んでいないフォルダは、Drive で探してから使う(同じ名前のフォルダを増やさない)
 */
export async function ensureFolder(client: UploaderClient, vaultId: string, folderPath: string): Promise<string> {
  let parentId = vaultId;
  let path = '';
  for (const name of folderPath.split('/').filter(Boolean)) {
    path = path ? `${path}/${name}` : name;
    const local = (await db.entries.where('path').equals(path).toArray()).find((e) => e.vaultId === vaultId && e.kind === 'folder');
    if (local) {
      parentId = local.id;
      continue;
    }
    const file = (await client.findChild(parentId, name, FOLDER_MIME)) ?? (await client.createFolder(name, parentId));
    await db.entries.put(toEntry({ ...file, parents: [parentId], path }, vaultId));
    parentId = file.id;
  }
  return parentId;
}
