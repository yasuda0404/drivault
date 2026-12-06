/**
 * ローカルの編集を Drive に保存する。
 *
 * - 編集はまずローカル DB(contents.dirty = 1)に入る。Drive への保存は入力が止まってから DELAY_MS 後
 * - 1 ファイルにつき同時に送るのは 1 本だけ。送信中に編集されたら、終わってから最新の本文をもう一度送る
 * - 保存前に Drive の版を確かめ、別の場所で変更されていたら上書きせず「競合」として止める
 * - 失敗したら RETRY_MS 後にやり直す。未サインインなら「待機」にして、サインイン後の resumeAll() で再開する
 */
import type { DriveClient } from '../drive';
import { db } from './db';

const DELAY_MS = 2500;
const RETRY_MS = 15_000;

export type SaveState =
  | { kind: 'saved'; at: number }
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'waiting' }
  | { kind: 'error'; message: string }
  | { kind: 'conflict' };

export type SaverClient = Pick<DriveClient, 'getMetadata' | 'updateContent'>;

export class Saver {
  private readonly states = new Map<string, SaveState>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<string>();
  private readonly again = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(
    /** サインインしていなければ null */
    private readonly getClient: () => SaverClient | null,
    private readonly delayMs = DELAY_MS,
    private readonly retryMs = RETRY_MS,
  ) {}

  /** ローカルの本文を書き換え、保存を予約する */
  async edit(id: string, text: string): Promise<void> {
    const updated = await db.contents.update(id, { text, dirty: 1, editedAt: Date.now() });
    if (!updated) throw new Error('本文がまだ取り込まれていないノートは編集できません');
    if (this.states.get(id)?.kind !== 'conflict') this.schedule(id);
  }

  /**
   * エディタの外から本文を書き換える(名前変更に合わせた題名の更新など)。
   * fetchedAt も更新して、表示中のエディタに中身を差し替えさせる。
   */
  async replace(id: string, text: string): Promise<void> {
    const now = Date.now();
    const updated = await db.contents.update(id, { text, dirty: 1, editedAt: now, fetchedAt: now });
    if (!updated) throw new Error('本文がまだ取り込まれていないノートは書き換えられません');
    if (this.states.get(id)?.kind !== 'conflict') this.schedule(id);
  }

  /** delay 後に保存する(既に予約があれば置き換える) */
  schedule(id: string, delay = this.delayMs): void {
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.flush(id);
      }, delay),
    );
    if (!this.inFlight.has(id)) this.set(id, { kind: 'pending' });
  }

  /** すぐに保存する(Cmd+S など) */
  saveNow(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    return this.flush(id);
  }

  /** 競合を無視して、ローカルの本文で Drive を上書きする */
  overwrite(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    return this.flush(id, true);
  }

  /** ローカルの編集を捨てたあとなどに、状態を消す */
  forget(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.states.delete(id);
    this.emit();
  }

  /** 未保存のノートをすべて保存し直す(起動時・サインイン時) */
  async resumeAll(): Promise<void> {
    const ids = (await db.contents.where('dirty').equals(1).primaryKeys()) as string[];
    for (const id of ids) {
      const kind = this.states.get(id)?.kind;
      if (kind !== 'conflict' && kind !== 'saving') this.schedule(id, 0);
    }
  }

  state(id: string): SaveState | undefined {
    return this.states.get(id);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 実行中・予約中の保存がすべて終わるまで待つ(テスト用) */
  async idle(): Promise<void> {
    while (this.running || this.timers.size) {
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  /** 実行中の flush の数(DB を読んでいる間など、inFlight に入る前も数える) */
  private running = 0;

  private async flush(id: string, force = false): Promise<void> {
    this.running++;
    try {
      await this.flushInner(id, force);
    } finally {
      this.running--;
    }
  }

  private async flushInner(id: string, force: boolean): Promise<void> {
    if (this.inFlight.has(id)) {
      this.again.add(id);
      return;
    }
    const content = await db.contents.get(id);
    if (!content?.dirty) {
      if (this.states.get(id)?.kind !== 'saved') this.states.delete(id);
      this.emit();
      return;
    }
    const client = this.getClient();
    if (!client) {
      this.set(id, { kind: 'waiting' });
      return;
    }

    this.inFlight.add(id);
    this.set(id, { kind: 'saving' });
    try {
      if (!force) {
        const meta = await client.getMetadata(id);
        const remote = meta.md5Checksum ?? meta.version;
        if (content.revision && remote && remote !== content.revision) {
          this.set(id, { kind: 'conflict' });
          return;
        }
      }
      const sent = content.text;
      const file = await client.updateContent(id, sent);
      const revision = file.md5Checksum ?? file.version ?? '';
      const stillDirty = await db.transaction('rw', db.contents, db.entries, async () => {
        const current = await db.contents.get(id);
        if (!current) return false;
        const changed = current.text !== sent;
        await db.contents.update(id, changed ? { revision } : { revision, dirty: 0 });
        await db.entries.update(id, {
          revision,
          ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
          ...(file.size ? { size: Number(file.size) } : {}),
        });
        return changed;
      });
      if (stillDirty) this.again.add(id);
      else this.set(id, { kind: 'saved', at: Date.now() });
    } catch (e) {
      this.schedule(id, this.retryMs);
      // schedule() は「保存待ち」にするので、そのあとでエラーを表示する
      this.set(id, { kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      this.inFlight.delete(id);
      if (this.again.delete(id) && this.states.get(id)?.kind !== 'conflict') this.schedule(id);
    }
  }

  private set(id: string, state: SaveState): void {
    this.states.set(id, state);
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
