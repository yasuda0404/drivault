/**
 * クイックスイッチャー(⌘O)。ノート名で絞り込んで開く。名前が無ければその名前で作れる。
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { filterByName, normalize } from '../search/text';
import { db } from '../vault/db';
import { validateNoteName } from '../vault/notes';
import { displayName } from '../vault/tree';

interface Item {
  id: string;
  name: string;
  path: string;
  normName: string;
  normPath: string;
}

type Row = { kind: 'note'; item: Item } | { kind: 'create'; name: string };

export function QuickSwitcher(props: {
  vaultId: string;
  recent: readonly string[];
  onOpen: (id: string) => void;
  /** サインインしていなければ null(作成できない) */
  onCreate: ((name: string) => void) | null;
  onClose: () => void;
}) {
  const { vaultId, recent, onOpen, onCreate, onClose } = props;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const entries = useLiveQuery(() => db.entries.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  const items = useMemo<Item[]>(
    () =>
      (entries ?? [])
        .filter((e) => e.kind === 'note')
        .map((e) => {
          const name = displayName(e);
          return { id: e.id, name, path: e.path, normName: normalize(name), normPath: normalize(e.path) };
        }),
    [entries],
  );

  const rows = useMemo<Row[]>(() => {
    const q = query.trim();
    if (!q) {
      // 空のときは最近開いたノート
      const byId = new Map(items.map((i) => [i.id, i]));
      return recent.flatMap((id) => {
        const item = byId.get(id);
        return item ? [{ kind: 'note' as const, item }] : [];
      });
    }
    const found: Row[] = filterByName(items, q, 30).map((item) => ({ kind: 'note', item }));
    const exact = items.some((i) => i.normName === normalize(q));
    if (onCreate && !exact && !validateNoteName(q)) found.push({ kind: 'create', name: q });
    return found;
  }, [items, query, recent, onCreate]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === 'note') onOpen(row.item.id);
    else onCreate?.(row.name);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setActive((a) => Math.min(a + 1, rows.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setActive((a) => Math.max(a - 1, 0));
        break;
      case 'Enter':
        e.preventDefault();
        // Shift+Enter は一覧に関係なく、入力した名前で作る(Obsidian と同じ)
        if (e.shiftKey && onCreate && query.trim() && !validateNoteName(query)) choose({ kind: 'create', name: query.trim() });
        else choose(rows[active]);
        break;
      case 'Escape':
        e.preventDefault();
        onClose();
        break;
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher" role="dialog" aria-modal="true" aria-label="ノートを開く">
        <input
          className="switcher-input"
          autoFocus
          value={query}
          placeholder="ノート名を入力…"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls="switcher-list"
          aria-activedescendant={rows.length ? `switcher-row-${active}` : undefined}
        />
        <ul className="switcher-list" id="switcher-list" role="listbox" ref={listRef}>
          {rows.map((row, i) => (
            <li
              key={row.kind === 'note' ? row.item.id : 'create'}
              id={`switcher-row-${i}`}
              data-index={i}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseMove={() => setActive(i)}
              onClick={() => choose(row)}
            >
              {row.kind === 'note' ? (
                <>
                  <span className="switcher-name">{row.item.name}</span>
                  <span className="switcher-path">{row.item.path}</span>
                </>
              ) : (
                <span className="switcher-name">「{row.name}」を作成</span>
              )}
            </li>
          ))}
          {!rows.length && <li className="switcher-empty">{query.trim() ? '見つかりません' : '最近開いたノートはありません'}</li>}
        </ul>
        <p className="switcher-hint">↑↓ で選択 · Enter で開く{onCreate ? ' · Shift+Enter で作成' : ''} · Esc で閉じる</p>
      </div>
    </div>
  );
}
