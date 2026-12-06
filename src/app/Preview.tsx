import { useLiveQuery } from 'dexie-react-hooks';
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime';
import { useMemo, type ComponentProps } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderMarkdown } from '../markdown/render';
import { db } from '../vault/db';
import { LinkIndex } from '../vault/links';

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
  const notes = useLiveQuery(
    () =>
      db.entries
        .where('vaultId')
        .equals(vaultId)
        .filter((e) => e.kind === 'note')
        .toArray(),
    [vaultId],
  );
  const index = useMemo(() => new LinkIndex(notes ?? []), [notes]);

  const content = useMemo(() => {
    const components: Partial<Components> = {
      a: (p: ComponentProps<'a'>) => <Anchor {...p} index={index} fromPath={path} onNavigate={onNavigate} />,
      // #タグ はクリックでそのタグを検索する
      span: (p: ComponentProps<'span'> & { 'data-tag'?: string }) => {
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
      },
    };
    return toJsxRuntime(rendered.hast, { Fragment, jsx, jsxs, components });
  }, [rendered, index, path, onNavigate, onSearch]);

  return (
    <div className="preview">
      {rendered.frontmatter && (
        <details className="frontmatter">
          <summary>プロパティ</summary>
          <pre>{rendered.frontmatter}</pre>
        </details>
      )}
      {content}
    </div>
  );
}

type AnchorProps = ComponentProps<'a'> & {
  'data-target'?: string;
  'data-heading'?: string;
  index: LinkIndex;
  fromPath: string;
  onNavigate: (id: string) => void;
};

function Anchor({ index, fromPath, onNavigate, children, ...p }: AnchorProps) {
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
