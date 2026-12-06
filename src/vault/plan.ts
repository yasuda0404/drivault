/**
 * Drive のメタデータとローカル DB を比べて、同期で何をするかを決める(副作用なし)。
 */
import { FOLDER_MIME, type DriveFile } from '../drive';
import type { Entry, EntryKind } from './db';
import type { VaultEntry } from './list';

export function entryKind(mimeType: string, name: string): EntryKind {
  if (mimeType === FOLDER_MIME) return 'folder';
  return name.toLowerCase().endsWith('.md') ? 'note' : 'file';
}

/** Drive のメタデータをローカル DB の形にする */
export function toEntry(f: VaultEntry, vaultId: string): Entry {
  const entry: Entry = {
    id: f.id,
    vaultId,
    parentId: f.parents?.[0] ?? vaultId,
    name: f.name,
    path: f.path,
    kind: entryKind(f.mimeType, f.name),
    mimeType: f.mimeType,
  };
  if (f.modifiedTime) entry.modifiedTime = f.modifiedTime;
  const revision = f.md5Checksum ?? f.version;
  if (revision) entry.revision = revision;
  if (f.size) entry.size = Number(f.size);
  return entry;
}

export interface SyncPlan {
  /** 追加・更新する entries */
  upserts: Entry[];
  /** Drive から消えた(ゴミ箱を含む)ので消す entries の ID */
  removals: string[];
  /** 本文を取り直すノートの ID */
  fetches: string[];
}

/**
 * @param remote Drive にある Vault の全エントリ
 * @param localIds ローカル DB にある同じ Vault のエントリ ID
 * @param contentRevisions ローカルにある本文の版(ID → revision)
 * @param dirtyIds 未保存の編集があるノート。本文を上書きしないよう、取り直しも削除もしない
 */
export function planSync(
  remote: readonly Entry[],
  localIds: readonly string[],
  contentRevisions: ReadonlyMap<string, string>,
  dirtyIds: ReadonlySet<string> = new Set(),
): SyncPlan {
  const remoteIds = new Set(remote.map((e) => e.id));
  return {
    upserts: [...remote],
    removals: localIds.filter((id) => !remoteIds.has(id) && !dirtyIds.has(id)),
    fetches: remote
      .filter(
        (e) =>
          e.kind === 'note' &&
          !dirtyIds.has(e.id) &&
          (e.revision === undefined || contentRevisions.get(e.id) !== e.revision),
      )
      .map((e) => e.id),
  };
}

/** priority にある ID を先頭に並べ替える(残りは元の順) */
export function prioritize(ids: readonly string[], priority: ReadonlySet<string>): string[] {
  return [...ids.filter((id) => priority.has(id)), ...ids.filter((id) => !priority.has(id))];
}

export interface RemoteChange {
  fileId?: string;
  removed?: boolean;
  file?: DriveFile;
}

export interface ChangePlan {
  upserts: Entry[];
  removals: string[];
  /** フォルダの追加・移動・名前変更があった。配下のパスが変わるので一覧を取り直す */
  fullResync: boolean;
}

/**
 * Drive の変更一覧(changes.list)を、ローカル DB への反映内容にする。
 * Drive 全体の変更が来るので、Vault の中(ルートか、ローカルにあるフォルダの直下)のものだけを扱う。
 *
 * @param local ローカルにある Vault のエントリ(ID → Entry)
 * @param dirtyIds 未保存の編集があるノート。Drive 側で消されても、編集を失わないようローカルには残す
 */
export function planChanges(
  changes: readonly RemoteChange[],
  local: ReadonlyMap<string, Entry>,
  vaultId: string,
  dirtyIds: ReadonlySet<string> = new Set(),
): ChangePlan {
  const upserts = new Map<string, Entry>();
  const removals = new Set<string>();
  let fullResync = false;

  const folderPath = (id: string): string | null => {
    if (id === vaultId) return '';
    const e = local.get(id);
    return e?.kind === 'folder' ? e.path : null;
  };

  for (const c of changes) {
    const id = c.file?.id ?? c.fileId;
    if (!id || id === vaultId) continue;
    const known = local.get(id);
    const gone = c.removed || !c.file || c.file.trashed;
    const parentId = c.file?.parents?.[0];
    const parentPath = parentId ? folderPath(parentId) : null;

    if (gone || parentPath === null) {
      // 消えた・ゴミ箱へ・Vault の外へ移った(同じ一覧の前のほうで追加されていたら、それも取り消す)
      upserts.delete(id);
      if (known) {
        if (known.kind === 'folder') fullResync = true;
        else if (!dirtyIds.has(id)) {
          removals.add(id);
          upserts.delete(id);
        }
      }
      continue;
    }

    const file = c.file as DriveFile;
    if (file.mimeType === FOLDER_MIME) {
      // 新しいフォルダ(中身ごと移されてきた可能性がある)、名前変更、移動
      if (!known || known.name !== file.name || known.parentId !== parentId) fullResync = true;
      continue;
    }
    const path = parentPath ? `${parentPath}/${file.name}` : file.name;
    upserts.set(id, toEntry({ ...file, path }, vaultId));
    removals.delete(id);
  }
  return { upserts: [...upserts.values()], removals: [...removals], fullResync };
}
