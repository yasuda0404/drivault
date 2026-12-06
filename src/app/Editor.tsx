/**
 * CodeMirror 6 による Markdown エディタ。
 * エディタは「制御されない」部品として扱う。表示中は、エディタの中身が正。
 * 親から渡る text は、自分の編集が DB を一周して戻ってきたもの(打鍵より遅れることがある)なので、
 * それでは差し替えない。Drive から本文を取り直したときや、エディタの外から書き換えたとき
 * (fetchedAt が変わったとき)だけ差し替える。
 *
 * 画像のファイルをドロップ・貼り付けすると、onInsertFiles が返すリンクをその位置に入れる
 * (リンクを決める間に本文が変わっても、入れる位置はずれないように追いかける)。
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Annotation, EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';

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

export type FileSource = 'drop' | 'paste' | 'picker';

/** エディタの外(ボタンなど)から使う操作 */
export interface EditorApi {
  /** カーソルの位置(選択範囲があれば置き換え)にファイルを入れる */
  insertFiles(files: File[]): void;
}

/** 位置の目印。本文が変わるたびに動かす */
interface Marker {
  from: number;
  to: number;
}

export function Editor(props: {
  text: string;
  /** 本文を Drive から取り直した時刻。変わったときだけ text で差し替える */
  fetchedAt: number;
  onChange: (text: string) => void;
  onSaveNow: () => void;
  /** ファイルを受け取り、本文に入れる文字列を返す(入れるものが無ければ '') */
  onInsertFiles?: (files: File[], source: FileSource) => Promise<string>;
  apiRef?: Ref<EditorApi>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // コールバックが変わってもエディタを作り直さないよう、最新のものを ref で持つ
  const callbacks = useRef(props);
  callbacks.current = props;
  const markers = useRef(new Set<Marker>());

  /** from〜to をファイルのリンクで置き換える(リンクが決まるまで待つ) */
  const insertFiles = (v: EditorView, files: File[], source: FileSource, from: number, to: number) => {
    const handler = callbacks.current.onInsertFiles;
    if (!handler || !files.length) return;
    const marker: Marker = { from, to };
    markers.current.add(marker);
    void handler(files, source)
      .then((text) => {
        if (!text || view.current !== v) return;
        const end = Math.max(marker.from, marker.to);
        // 画像は行の途中に入れず、前後で改行して 1 行にする
        const doc = v.state.doc;
        const before = marker.from > 0 && doc.sliceString(marker.from - 1, marker.from) !== '\n' ? '\n' : '';
        const after = end < doc.length && doc.sliceString(end, end + 1) !== '\n' ? '\n' : '';
        const insert = `${before}${text}${after}`;
        v.dispatch({
          changes: { from: marker.from, to: end, insert },
          selection: { anchor: marker.from + before.length + text.length },
          scrollIntoView: true,
          userEvent: `input.${source}`,
        });
        v.focus();
      })
      .finally(() => markers.current.delete(marker));
  };

  useImperativeHandle(props.apiRef, () => ({
    insertFiles(files) {
      const v = view.current;
      if (!v) return;
      const { from, to } = v.state.selection.main;
      insertFiles(v, files, 'picker', from, to);
    },
  }));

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
            if (!u.docChanged) return;
            for (const m of markers.current) {
              m.from = u.changes.mapPos(m.from, 1);
              m.to = u.changes.mapPos(m.to, 1);
            }
            if (!u.transactions.some((t) => t.annotation(external))) {
              callbacks.current.onChange(u.state.doc.toString());
            }
          }),
          EditorView.domEventHandlers({
            dragover(e) {
              if (!e.dataTransfer?.types.includes('Files')) return false;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              return true;
            },
            drop(e, v) {
              const files = [...(e.dataTransfer?.files ?? [])];
              if (!files.length) return false;
              // ファイルはここで受け取る(ブラウザにファイルを開かせない)
              e.preventDefault();
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
              insertFiles(v, files, 'drop', pos, pos);
              return true;
            },
            paste(e, v) {
              const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
              if (!files.length) return false;
              e.preventDefault();
              const { from, to } = v.state.selection.main;
              insertFiles(v, files, 'paste', from, to);
              return true;
            },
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
