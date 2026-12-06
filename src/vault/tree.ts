/**
 * entries からファイルツリーを組み立てる(副作用なし)。
 */
import type { Entry } from './db';

export interface TreeNode {
  entry: Entry;
  children: TreeNode[];
}

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

/** "." で始まるもの(.obsidian など)は隠す */
export const isHidden = (e: Entry) => e.name.startsWith('.');

/**
 * ルート直下のノードを返す。フォルダが先、同じ種類の中は名前順(数字は数として比べる)。
 */
export function buildTree(entries: readonly Entry[], rootId: string): TreeNode[] {
  const byParent = new Map<string, Entry[]>();
  for (const e of entries) {
    if (isHidden(e)) continue;
    const list = byParent.get(e.parentId);
    if (list) list.push(e);
    else byParent.set(e.parentId, [e]);
  }
  const build = (parentId: string, seen: Set<string>): TreeNode[] =>
    (byParent.get(parentId) ?? [])
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || collator.compare(a.name, b.name))
      .map((entry) => ({
        entry,
        // 親子関係が循環していても止まるように、たどったフォルダを覚えておく
        children: entry.kind === 'folder' && !seen.has(entry.id) ? build(entry.id, new Set(seen).add(entry.id)) : [],
      }));
  return build(rootId, new Set([rootId]));
}

/** 表示名(ノートは .md を外す) */
export function displayName(e: Entry): string {
  return e.kind === 'note' ? e.name.replace(/\.md$/i, '') : e.name;
}
