import { useLiveQuery } from 'dexie-react-hooks';
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime';
import { createContext, useContext, useMemo, type ComponentProps } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderMarkdown } from '../markdown/render';
import { db, UPLOAD_PREFIX, type Entry } from '../vault/db';
import { LinkIndex } from '../vault/links';
import { VaultImage, type ImageProps } from './VaultImage';

/** Markdown の閲覧表示。HTML は文字列として挿入せず、構文木から React の要素を作る */
export function Preview(props: {
  text: string;
  path: string;
  vaultId: string;
  onNavigate: (id: string) => void;
  onSearch: (query: string) => void;
}) {
  const { text, path, vaultId, onNavigate, onSearch } = props;
  const rendered = useMemo(() => renderMarkdown(text), [text]);
  const all = useLiveQuery(() => db.entries.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  const uploads = useLiveQuery(() => db.uploads.where('vaultId').equals(vaultId).toArray(), [vaultId]);
  const { index, files, entries } = useMemo(() => {
    // アップロード待ちの画像も、Vault にあるものとして表示する
    const pending = (uploads ?? []).map(
      (u): Entry => ({
        id: `${UPLOAD_PREFIX}${u.id}`,
        vaultId: u.vaultId,
        parentId: '',
        name: u.name,
        path: u.folderPath ? `${u.folderPath}/${u.name}` : u.name,
        kind: 'file',
        mimeType: u.mimeType,
        size: u.size,
      }),
    );
    const list = [...(all ?? []), ...pending];
    return {
      // ノートへのリンク([[ノート]])と、添付ファイル(![[画像.png]])は別々に探す
      index: new LinkIndex(list.filter((e) => e.kind === 'note')),
      files: new LinkIndex(list.filter((e) => e.kind === 'file')),
      entries: new Map(list.map((e) => [e.id, e])),
    };
  }, [all, uploads]);

  const content = useMemo(() => toJsxRuntime(rendered.hast, { Fragment, jsx, jsxs, components }), [rendered]);
  const ctx = useMemo<PreviewContextValue>(
    () => ({ index, files, entries, path, onNavigate, onSearch }),
    [index, files, entries, path, onNavigate, onSearch],
  );

  return (
    <div className="preview">
      {rendered.frontmatter && (
        <details className="frontmatter">
          <summary>プロパティ</summary>
          <pre>{rendered.frontmatter}</pre>
        </details>
      )}
      <PreviewContext.Provider value={ctx}>{content}</PreviewContext.Provider>
    </div>
  );
}

/**
 * リンクの解決に使うものは context で渡す。
 * components の関数を毎回作り直すと、React が別の部品とみなして作り直す(画像が読み込み直しでちらつく)ため、
 * components は固定にしておく
 */
interface PreviewContextValue {
  index: LinkIndex;
  files: LinkIndex;
  entries: ReadonlyMap<string, Entry>;
  path: string;
  onNavigate: (id: string) => void;
  onSearch: (query: string) => void;
}

const PreviewContext = createContext<PreviewContextValue | null>(null);

function usePreview(): PreviewContextValue {
  const v = useContext(PreviewContext);
  if (!v) throw new Error('PreviewContext がありません');
  return v;
}

const components: Partial<Components> = {
  a: (p: ComponentProps<'a'>) => <Anchor {...p} />,
  img: (p: Omit<ImageProps, 'files' | 'entries' | 'fromPath'>) => <PreviewImage {...p} />,
  span: (p: ComponentProps<'span'> & { 'data-tag'?: string }) => <TagSpan {...p} />,
};

function PreviewImage(p: Omit<ImageProps, 'files' | 'entries' | 'fromPath'>) {
  const { files, entries, path } = usePreview();
  return <VaultImage {...p} files={files} entries={entries} fromPath={path} />;
}

/** #タグ はクリックでそのタグを検索する */
function TagSpan(p: ComponentProps<'span'> & { 'data-tag'?: string }) {
  const { onSearch } = usePreview();
  const tag = p['data-tag'];
  if (!tag || !String(p.className ?? '').split(' ').includes('tag')) return <span {...p} />;
  return (
    <span
      className="tag"
      role="button"
      tabIndex={0}
      title={`#${tag} を検索`}
      onClick={() => onSearch(`#${tag}`)}
      onKeyDown={(e) => e.key === 'Enter' && onSearch(`#${tag}`)}
    >
      {p.children}
    </span>
  );
}

type AnchorProps = ComponentProps<'a'> & {
  'data-target'?: string;
  'data-heading'?: string;
};

function Anchor({ children, ...p }: AnchorProps) {
  const { index, path: fromPath, onNavigate } = usePreview();
  const className = p.className ?? '';
  const href = p.href ?? '';

  // [[wikilink]]
  if (className.split(' ').includes('wikilink')) {
    const target = p['data-target'] ?? '';
    const id = target ? index.resolve(target, fromPath) : null;
    const embed = className.includes('embed');
    return (
      <a
        href="#"
        className={`${className}${id || !target ? '' : ' unresolved'}`}
        title={id ? target : target ? `「${target}」はまだありません` : undefined}
        onClick={(e) => {
          e.preventDefault();
          if (id) onNavigate(id);
        }}
      >
        {embed && <span className="embed-mark">埋め込み: </span>}
        {children}
      </a>
    );
  }

  // [テキスト](other.md) のような Vault 内への相対リンク
  if (href && !/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith('#')) {
    const target = safeDecode(href.split('#')[0] ?? '');
    const id = /\.md$/i.test(target) ? index.resolveRelative(target, fromPath) : null;
    return (
      <a
        href="#"
        className={id ? 'wikilink' : 'wikilink unresolved'}
        onClick={(e) => {
          e.preventDefault();
          if (id) onNavigate(id);
        }}
      >
        {children}
      </a>
    );
  }

  // 外部リンクは新しいタブで開き、こちらのページを操作させない
  const external = /^https?:/i.test(href);
  return (
    <a {...p} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {children}
    </a>
  );
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
