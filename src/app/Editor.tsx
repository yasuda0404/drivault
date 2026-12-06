/**
 * CodeMirror 6 による Markdown エディタ。
 * エディタは「制御されない」部品として扱う。表示中は、エディタの中身が正。
 * 親から渡る text は、自分の編集が DB を一周して戻ってきたもの(打鍵より遅れることがある)なので、
 * それでは差し替えない。Drive から本文を取り直したときや、エディタの外から書き換えたとき
 * (fetchedAt が変わったとき)だけ差し替える。
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Annotation, EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef } from 'react';

/** 外からの差し替えであることの印(onChange に流さない) */
const external = Annotation.define<boolean>();

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.6em', fontWeight: '700' },
  { tag: tags.heading2, fontSize: '1.35em', fontWeight: '700' },
  { tag: tags.heading3, fontSize: '1.15em', fontWeight: '700' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent)' },
  { tag: tags.monospace, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.92em' },
  { tag: [tags.processingInstruction, tags.meta, tags.quote, tags.contentSeparator], color: 'var(--muted)' },
  // フロントマター(YAML)
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--muted)' },
  { tag: [tags.string, tags.number, tags.bool, tags.null], color: 'var(--accent)' },
]);

const theme = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: '15px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': {
    fontFamily: "system-ui, -apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif",
    lineHeight: '1.75',
    caretColor: 'var(--accent)',
    padding: '0 0 40vh',
  },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--accent-soft)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--accent-soft)' },
  '.cm-placeholder': { color: 'var(--muted)' },
  '.cm-panels': { backgroundColor: 'var(--sidebar)', color: 'var(--text)' },
});

export function Editor(props: {
  text: string;
  /** 本文を Drive から取り直した時刻。変わったときだけ text で差し替える */
  fetchedAt: number;
  onChange: (text: string) => void;
  onSaveNow: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // コールバックが変わってもエディタを作り直さないよう、最新のものを ref で持つ
  const callbacks = useRef(props);
  callbacks.current = props;

  useEffect(() => {
    const v = new EditorView({
      parent: host.current as HTMLDivElement,
      state: EditorState.create({
        doc: callbacks.current.text,
        extensions: [
          history(),
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => (callbacks.current.onSaveNow(), true) },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          // 先頭の --- で囲んだ部分は YAML として扱う(Markdown の見出しと誤認させない)
          yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }),
          syntaxHighlighting(markdownHighlight),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          placeholder('ここに書く…'),
          theme,
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(external))) {
              callbacks.current.onChange(u.state.doc.toString());
            }
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, []);

  // Drive から取り直した本文で差し替える(取り消しの履歴には入れない)
  const latestText = useRef(props.text);
  latestText.current = props.text;
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current !== latestText.current) {
      v.dispatch({
        changes: { from: 0, to: current.length, insert: latestText.current },
        annotations: [external.of(true), Transaction.addToHistory.of(false)],
      });
    }
  }, [props.fetchedAt]);

  return <div className="editor" ref={host} />;
}
