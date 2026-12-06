/**
 * 全文検索(⌘⇧F)。サイドバーに表示する。
 */
import { useEffect, useRef, useState } from 'react';
import { loadSearchDocs } from '../search/docs';
import { searchDocs, type SearchHit, type Snippet } from '../search/text';

const DEBOUNCE_MS = 150;

export function SearchPanel(props: {
  vaultId: string;
  query: string;
  onQueryChange: (q: string) => void;
  selected: string | null;
  onOpen: (id: string) => void;
  /** 変わるたびに入力欄へフォーカスする */
  focusSignal: number;
}) {
  const { vaultId, query, onQueryChange, onOpen } = props;
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [props.focusSignal]);

  useEffect(() => {
    if (!query.trim()) {
      setHits(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const t0 = performance.now();
      loadSearchDocs(vaultId)
        .then((docs) => {
          if (cancelled) return;
          setHits(searchDocs(docs, query));
          setElapsed(performance.now() - t0);
        })
        .catch(() => !cancelled && setHits([]));
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [vaultId, query]);

  return (
    <div className="search-panel">
      <input
        ref={input}
        type="search"
        className="search-input"
        value={query}
        placeholder="Vault 内を検索…"
        aria-label="Vault 内を検索"
        onChange={(e) => onQueryChange(e.target.value)}
      />
      <p className="search-hint">
        {hits === null
          ? '空白で区切るとすべてを含むノート、"…" で囲むと語句で探します'
          : `${hits.length === 100 ? '100 件以上' : `${hits.length} 件`}(${Math.round(elapsed)} ms)`}
      </p>
      {hits && (
        <ul className="search-results">
          {hits.map((h) => (
            <li key={h.doc.id}>
              <button
                type="button"
                className={props.selected === h.doc.id ? 'selected' : ''}
                onClick={() => onOpen(h.doc.id)}
                title={h.doc.path}
              >
                <span className="search-name">{h.doc.name}</span>
                {h.matches > 1 && <span className="search-count">{h.matches >= 50 ? '50+' : h.matches}</span>}
                {h.snippet && <SnippetView snippet={h.snippet} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 一致箇所を <mark> で囲む(HTML として挿入せず、文字列を分けて組み立てる) */
function SnippetView({ snippet }: { snippet: Snippet }) {
  const parts: React.ReactNode[] = [];
  let pos = 0;
  snippet.ranges.forEach(([from, to], i) => {
    if (from > pos) parts.push(snippet.text.slice(pos, from));
    parts.push(<mark key={i}>{snippet.text.slice(from, to)}</mark>);
    pos = to;
  });
  if (pos < snippet.text.length) parts.push(snippet.text.slice(pos));
  return (
    <span className="search-snippet">
      {snippet.head && '…'}
      {parts}
      {snippet.tail && '…'}
    </span>
  );
}
