/**
 * Vault 内の画像を表示用に取り出す。
 *
 * - 中身は IndexedDB(blobs)にキャッシュし、版(revision)が同じならそこから返す
 * - 未サインインでもキャッシュにあれば(古い版でも)返す
 * - 同じ画像を同時に頼まれたら、Drive へは 1 回だけ取りに行く
 * - キャッシュの合計が上限を超えたら、最後に使ったのが古いものから消す
 */
import type { DriveClient } from '../drive';
import { db, UPLOAD_PREFIX, type CachedBlob } from './db';

export type ImageClient = Pick<DriveClient, 'getBlob'>;

export interface ImageEntry {
  id: string;
  revision?: string;
  mimeType: string;
}

/** キャッシュの上限(バイト) */
export const CACHE_LIMIT = 200 * 1024 * 1024;
/** usedAt を書き直す間隔(表示のたびに書き込まないように) */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export class NotSignedInError extends Error {
  constructor() {
    super('サインインすると表示されます');
    this.name = 'NotSignedInError';
  }
}

const inFlight = new Map<string, Promise<Blob>>();

export function loadImage(client: ImageClient | null, entry: ImageEntry, limit = CACHE_LIMIT): Promise<Blob> {
  const key = `${entry.id}@${entry.revision ?? ''}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = load(client, entry, limit).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function load(client: ImageClient | null, entry: ImageEntry, limit: number): Promise<Blob> {
  // アップロード待ちの画像は、待ちの中身から表示する
  if (entry.id.startsWith(UPLOAD_PREFIX)) {
    const stored = await db.uploadData.get(entry.id.slice(UPLOAD_PREFIX.length));
    if (!stored) throw new Error('アップロード待ちの画像が見つかりません');
    return new Blob([stored.data], { type: entry.mimeType });
  }
  const cached = await db.blobs.get(entry.id);
  const fresh = cached && (!entry.revision || cached.revision === entry.revision);
  if (cached && (fresh || !client)) {
    if (Date.now() - cached.usedAt > TOUCH_INTERVAL_MS) await db.blobs.update(entry.id, { usedAt: Date.now() });
    return toBlob(cached);
  }
  if (!client) throw new NotSignedInError();

  const blob = await client.getBlob(entry.id);
  const record: CachedBlob = {
    id: entry.id,
    revision: entry.revision ?? '',
    mimeType: blob.type || entry.mimeType,
    data: await blob.arrayBuffer(),
    size: blob.size,
    usedAt: Date.now(),
  };
  await db.blobs.put(record);
  await evict(limit);
  return toBlob(record);
}

function toBlob(c: CachedBlob): Blob {
  return new Blob([c.data], { type: c.mimeType });
}

/** 合計が上限を超えていたら、古いものから消す(最後に入れたものは残す) */
export async function evict(limit = CACHE_LIMIT): Promise<void> {
  const all = await db.blobs.orderBy('usedAt').toArray();
  let total = all.reduce((sum, b) => sum + b.size, 0);
  const remove: string[] = [];
  for (const b of all.slice(0, -1)) {
    if (total <= limit) break;
    remove.push(b.id);
    total -= b.size;
  }
  if (remove.length) await db.blobs.bulkDelete(remove);
}
