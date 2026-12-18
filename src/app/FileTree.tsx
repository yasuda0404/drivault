/**
 * ファイルツリー。
 * - フォルダの開閉(開いているフォルダは覚えておく。開いたノートのフォルダは自動で開く)
 * - 右クリックメニュー
 *   - フォルダ: 新規ノート・新規フォルダ(そのフォルダの中に)・フォルダの設定(__init__.md)・フォルダを削除
 *   - ファイル: 削除
 *   - 余白: 新規ノート・新規フォルダ(Vault の直下に)・Vault の設定(直下の __init__.md)
 * - ファイル・フォルダをドラッグしてフォルダ(またはノートのあるフォルダ・Vault の直下)へ移動。
 *   フォルダを別のフォルダに落とすと入れ子になる(自分自身や配下のフォルダへは移せない)
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, type Entry } from '../vault/db';
import { buildTree, displayName, type TreeNode } from '../vault/tree';
import { ENTRY_DRAG_TYPE } from './drag';

const EXPANDED_KEY = 'drivault.expandedFolders';
/** ドラッグ中、閉じたフォルダの上にこれだけ留まると開く */
const HOVER_OPEN_MS = 600;

function loadExpanded(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveExpanded(s: ReadonlySet<string>): void {
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...s]));
  } catch {
    /* 覚えておけなくても動作には関係ない */
  }
}

type MenuTarget = { kind: 'root' } | { kind: 'entry'; entry: Entry };

interface Menu {
  x: number;
  y: number;
  target: MenuTarget;
}

export function FileTree(props: {
  vaultId: string;
  selected: string | null;
  onSelect: (id: string) => void;
  /** サインイン中など、作成・移動ができるとき */
  canEdit: boolean;
  onCreateIn: (parentId: string) => void;
  /** フォルダの設定(__init__.md)を開く(無ければ作る) */
  onOpenSettings: (folderId: string) => void;
  /** フォルダを作る。失敗したら例外(名前の入力欄にエラーを出す) */
  onCreateFolder: (parentId: string, name: string) => Promise<void>;
  /** ファイル・フォルダを削除する(確認は呼び出し側で行う) */
  onTrash: (entry: Entry) => void;
  onMove: (id: string, parentId: string) => void;
}) {
  const { vaultId, selected, canEdit } = props;
  const entries = useLiveQuery(() => db.entries.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  const byId = useMemo(() => new Map((entries ?? []).map((e) => [e.id, e])), [entries]);
  const tree = useMemo(() => (entries ? buildTree(entries, vaultId) : []), [entries, vaultId]);
  const notes = entries?.filter((e) => e.kind === 'note').length ?? 0;

  const [expanded, setExpanded] = useState<Set<string>>(loadExpanded);
  const toggle = (id: string, open?: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      saveExpanded(next);
      return next;
    });

  // 開いたノートが閉じたフォルダの中にあれば、そこまで開く
  useEffect(() => {
    if (!selected) return;
    const ancestors: string[] = [];
    for (let e = byId.get(selected); e && e.parentId !== vaultId; e = byId.get(e.parentId)) {
      if (ancestors.includes(e.parentId)) break;
      ancestors.push(e.parentId);
    }
    if (ancestors.some((id) => !expanded.has(id))) {
      setExpanded((prev) => {
        const next = new Set([...prev, ...ancestors]);
        saveExpanded(next);
        return next;
      });
    }
    // expanded は依存に入れない(手で閉じたフォルダを開き直さないため)
  }, [selected, byId, vaultId]);

  // ---- 右クリックメニュー ----
  const [menu, setMenu] = useState<Menu | null>(null);
  const openMenu = (e: React.MouseEvent, target: MenuTarget) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, target });
  };
  const closeMenu = useCallback(() => setMenu(null), []);

  // ---- 新規フォルダの名前の入力欄(作る場所のフォルダ ID。Vault の直下なら vaultId) ----
  const [newFolderIn, setNewFolderIn] = useState<string | null>(null);
  const startNewFolder = (parentId: string) => {
    if (parentId !== vaultId) toggle(parentId, true);
    setNewFolderIn(parentId);
  };

  // ---- ドラッグ&ドロップ ----
  const [dragging, setDragging] = useState<Entry | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // ツリー内の移動はサインイン中だけ(エディタへのドラッグはいつでもできる)
  const canDropInto = (parentId: string) => canEdit && !!dragging && canDropIntoId(dragging.id, parentId);

  const dragOver = (e: React.DragEvent, parentId: string, openFolder?: string) => {
    if (!dragging) return;
    e.stopPropagation();
    if (!canDropInto(parentId)) {
      setDropTarget(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTarget !== parentId) {
      setDropTarget(parentId);
      clearTimeout(hoverTimer.current);
      if (openFolder && !expanded.has(openFolder)) {
        hoverTimer.current = setTimeout(() => toggle(openFolder, true), HOVER_OPEN_MS);
      }
    }
  };

  const drop = (e: React.DragEvent, parentId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData(ENTRY_DRAG_TYPE);
    endDrag();
    if (id && canEdit && canDropIntoId(id, parentId)) props.onMove(id, parentId);
  };
  const canDropIntoId = (id: string, parentId: string) => {
    const e = byId.get(id);
    if (!e || e.parentId === parentId) return false;
    // フォルダは自分自身や配下のフォルダへは移せない(移動先の祖先をたどって確かめる)
    for (let p: string | undefined = parentId, n = 0; p && p !== vaultId && n < 1000; p = byId.get(p)?.parentId, n++) {
      if (p === e.id) return false;
    }
    return true;
  };

  const endDrag = () => {
    clearTimeout(hoverTimer.current);
    setDragging(null);
    setDropTarget(null);
  };

  const newFolderInput =
    newFolderIn === null ? null : (
      <NewFolderInput
        key={newFolderIn}
        onSubmit={(name) => props.onCreateFolder(newFolderIn, name).then(() => setNewFolderIn(null))}
        onCancel={() => setNewFolderIn(null)}
      />
    );

  const ctx: NodeContext = {
    newFolderIn,
    newFolderInput,
    selected,
    expanded,
    dropTarget,
    draggingId: dragging?.id ?? null,
    canEdit,
    toggle,
    onSelect: props.onSelect,
    openMenu,
    startDrag: (e, entry) => {
      e.dataTransfer.setData(ENTRY_DRAG_TYPE, entry.id);
      // ツリー内では移動、エディタに落とせばリンクの挿入(コピー)。フォルダはリンクにできないので移動だけ
      e.dataTransfer.effectAllowed = entry.kind === 'folder' ? 'move' : 'copyMove';
      setDragging(entry);
    },
    endDrag,
    dragOver,
    drop,
  };

  if (!entries) return null;
  if (!entries.length) return <p className="empty">まだ取り込んでいません。サインインすると同期します。</p>;

  return (
    <nav
      className={`tree${dropTarget === vaultId ? ' drop-root' : ''}`}
      aria-label="ファイル"
      onContextMenu={(e) => openMenu(e, { kind: 'root' })}
      onDragOver={(e) => dragOver(e, vaultId)}
      onDrop={(e) => drop(e, vaultId)}
    >
      {dragging && dragging.parentId !== vaultId && <p className="drop-hint">ここに離すと Vault の直下へ移動</p>}
      <ul>
        {newFolderIn === vaultId && newFolderInput}
        {tree.map((n) => (
          <Node key={n.entry.id} node={n} ctx={ctx} />
        ))}
      </ul>
      <p className="tree-footer">ノート {notes} 件</p>
      {menu && (
        <ContextMenu
          menu={menu}
          canEdit={canEdit}
          onCreateNote={(parentId) => props.onCreateIn(parentId)}
          onOpenSettings={props.onOpenSettings}
          onCreateFolder={startNewFolder}
          onTrash={props.onTrash}
          vaultId={vaultId}
          onClose={closeMenu}
        />
      )}
    </nav>
  );
}

interface NodeContext {
  newFolderIn: string | null;
  newFolderInput: React.ReactNode;
  selected: string | null;
  expanded: ReadonlySet<string>;
  dropTarget: string | null;
  draggingId: string | null;
  canEdit: boolean;
  toggle: (id: string, open?: boolean) => void;
  onSelect: (id: string) => void;
  openMenu: (e: React.MouseEvent, target: MenuTarget) => void;
  startDrag: (e: React.DragEvent, entry: Entry) => void;
  endDrag: () => void;
  dragOver: (e: React.DragEvent, parentId: string, openFolder?: string) => void;
  drop: (e: React.DragEvent, parentId: string) => void;
}

function Node({ node, ctx }: { node: TreeNode; ctx: NodeContext }) {
  const { entry, children } = node;

  if (entry.kind === 'folder') {
    const open = ctx.expanded.has(entry.id);
    return (
      <li>
        <button
          type="button"
          className={`tree-folder${ctx.dropTarget === entry.id ? ' drop-target' : ''}${ctx.draggingId === entry.id ? ' dragging' : ''}`}
          aria-expanded={open}
          title={entry.path}
          draggable
          onClick={() => ctx.toggle(entry.id)}
          onContextMenu={(e) => ctx.openMenu(e, { kind: 'entry', entry })}
          onDragStart={(e) => ctx.startDrag(e, entry)}
          onDragEnd={ctx.endDrag}
          onDragOver={(e) => ctx.dragOver(e, entry.id, entry.id)}
          onDrop={(e) => ctx.drop(e, entry.id)}
        >
          <span className="caret" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          {entry.name}
        </button>
        {open && (
          <ul>
            {ctx.newFolderIn === entry.id && ctx.newFolderInput}
            {children.map((n) => (
              <Node key={n.entry.id} node={n} ctx={ctx} />
            ))}
          </ul>
        )}
      </li>
    );
  }

  // ファイルの上に離したら、そのファイルのあるフォルダへ
  const dragProps = {
    draggable: true,
    onDragStart: (e: React.DragEvent) => ctx.startDrag(e, entry),
    onDragEnd: ctx.endDrag,
    onDragOver: (e: React.DragEvent) => ctx.dragOver(e, entry.parentId),
    onDrop: (e: React.DragEvent) => ctx.drop(e, entry.parentId),
    onContextMenu: (e: React.MouseEvent) => ctx.openMenu(e, { kind: 'entry', entry }),
  };
  const dragging = ctx.draggingId === entry.id ? ' dragging' : '';

  if (entry.kind === 'file') {
    return (
      <li>
        <span className={`tree-file${dragging}`} title={`${entry.path}(ノート以外のファイル)`} {...dragProps}>
          {entry.name}
        </span>
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        className={`tree-note${ctx.selected === entry.id ? ' selected' : ''}${dragging}`}
        aria-current={ctx.selected === entry.id ? 'page' : undefined}
        onClick={() => ctx.onSelect(entry.id)}
        title={entry.path}
        {...dragProps}
      >
        {displayName(entry)}
      </button>
    </li>
  );
}

function ContextMenu(props: {
  menu: Menu;
  vaultId: string;
  canEdit: boolean;
  onCreateNote: (parentId: string) => void;
  onCreateFolder: (parentId: string) => void;
  onOpenSettings: (folderId: string) => void;
  onTrash: (entry: Entry) => void;
  onClose: () => void;
}) {
  const { menu, onClose, canEdit } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const close = (e: Event) => {
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      // ↑↓ でメニューの項目を移る
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const { target } = menu;
  const entry = target.kind === 'entry' ? target.entry : null;
  const label = entry ? (entry.kind === 'note' ? displayName(entry) : entry.name) : 'Vault の直下';
  // 作成はフォルダの中か Vault の直下に
  const parentId = !entry ? props.vaultId : entry.kind === 'folder' ? entry.id : null;
  // anytime: サインインしていなくても使える(既にある設定を開くだけのこともあるため)
  const items: { label: string; danger?: boolean; anytime?: boolean; run: () => void }[] = [];
  if (parentId) {
    items.push({ label: '新規ノート', run: () => props.onCreateNote(parentId) });
    items.push({ label: '新規フォルダ', run: () => props.onCreateFolder(parentId) });
    items.push({ label: entry ? 'フォルダの設定' : 'Vault の設定', anytime: true, run: () => props.onOpenSettings(parentId) });
  }
  if (entry) {
    items.push({ label: entry.kind === 'folder' ? 'フォルダを削除' : '削除', danger: true, run: () => props.onTrash(entry) });
  }

  // 画面の端からはみ出さないように
  const style = {
    left: Math.min(menu.x, window.innerWidth - 220),
    top: Math.min(menu.y, window.innerHeight - 40 - items.length * 32),
  };

  return (
    <div className="context-menu" role="menu" style={style} ref={ref} onContextMenu={(e) => e.preventDefault()}>
      <p className="context-label">{label}</p>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? 'danger' : undefined}
          disabled={!canEdit && !item.anytime}
          title={canEdit || item.anytime ? undefined : 'サインインすると使えます'}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** ツリーの中に出す、新しいフォルダの名前の入力欄。Enter で作成、Esc で取り消し */
function NewFolderInput(props: { onSubmit: (name: string) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const done = useRef(false);

  const submit = () => {
    if (busy || done.current) return;
    if (!value.trim()) {
      done.current = true;
      props.onCancel();
      return;
    }
    setBusy(true);
    setError(null);
    props
      .onSubmit(value)
      .then(() => {
        done.current = true;
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <li className="new-folder">
      <span className="caret" aria-hidden="true">
        ▸
      </span>
      <input
        autoFocus
        value={value}
        placeholder="フォルダの名前"
        aria-label="新しいフォルダの名前"
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') {
            done.current = true;
            props.onCancel();
          }
        }}
        onBlur={() => !error && submit()}
      />
      {error && <p className="error">{error}</p>}
    </li>
  );
}
