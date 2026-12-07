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
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { authStatus, driveClient, useAuth } from './auth-store';
import { ENTRY_DRAG_TYPE } from './drag';
import { editorImages, refreshImages, type ImageResolver } from './editor-images';
import { getSettings, useSettings } from './settings';
import { safeDecode, useVaultFiles } from './vault-files';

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
  // フォントはフォルダの設定(__init__.md)から、CSS の変数で受け取る
  '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: 'var(--editor-font-size, 15px)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': {
    fontFamily: "var(--editor-font, system-ui, -apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif)",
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
  /** 画像を表示するため、リンクを解決する Vault とノートのパス */
  vaultId: string;
  notePath: string;
  /** ファイルツリーから落としたノート・ファイルへのリンク(画像は block: true で 1 行にする) */
  onInsertEntry?: (id: string) => Promise<{ text: string; block: boolean } | null>;
  apiRef?: Ref<EditorApi>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // コールバックが変わってもエディタを作り直さないよう、最新のものを ref で持つ
  const callbacks = useRef(props);
  callbacks.current = props;
  const markers = useRef(new Set<Marker>());

  // 画像の表示: リンクの解決に使う一覧を ref で渡し、変わったら解決し直させる
  const settings = useSettings();
  const auth = useAuth();
  const { files, entries } = useVaultFiles(props.vaultId);
  const resolver = useRef<ImageResolver | null>(null);
  const imagesCompartment = useRef(new Compartment());
  const notePath = props.notePath;
  const signedIn = auth.status === 'signed-in';
  resolver.current = {
    resolve(ref) {
      const id = ref.markdown ? files.resolveRelative(safeDecode(ref.target), notePath) : files.resolve(ref.target, notePath);
      return id ? (entries.get(id) ?? null) : null;
    },
    client: () => (authStatus() === 'signed-in' ? driveClient() : null),
    signedIn,
  };
  useEffect(() => {
    view.current?.dispatch({ effects: refreshImages.of(null) });
  }, [files, entries, notePath, signedIn]);
  useEffect(() => {
    view.current?.dispatch({
      effects: imagesCompartment.current.reconfigure(settings.editorImages ? editorImages(() => resolver.current) : []),
    });
  }, [settings.editorImages]);

  /** from〜to を、produce が返す文字列で置き換える(文字列が決まるまで待ち、その間の編集に合わせて位置を動かす) */
  const insertLater = (
    v: EditorView,
    produce: () => Promise<{ text: string; block: boolean } | null>,
    userEvent: string,
    from: number,
    to: number,
  ) => {
    const marker: Marker = { from, to };
    markers.current.add(marker);
    void produce()
      .then((r) => {
        if (!r?.text || view.current !== v) return;
        const end = Math.max(marker.from, marker.to);
        // 画像は行の途中に入れず、前後で改行して 1 行にする
        const doc = v.state.doc;
        const before = r.block && marker.from > 0 && doc.sliceString(marker.from - 1, marker.from) !== '\n' ? '\n' : '';
        const after = r.block && end < doc.length && doc.sliceString(end, end + 1) !== '\n' ? '\n' : '';
        v.dispatch({
          changes: { from: marker.from, to: end, insert: `${before}${r.text}${after}` },
          selection: { anchor: marker.from + before.length + r.text.length },
          scrollIntoView: true,
          userEvent,
        });
        v.focus();
      })
      .finally(() => markers.current.delete(marker));
  };

  const insertFiles = (v: EditorView, files: File[], source: FileSource, from: number, to: number) => {
    const handler = callbacks.current.onInsertFiles;
    if (!handler || !files.length) return;
    insertLater(v, async () => ({ text: await handler(files, source), block: true }), `input.${source}`, from, to);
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
          imagesCompartment.current.of(getSettings().editorImages ? editorImages(() => resolver.current) : []),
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
              const types = e.dataTransfer?.types ?? [];
              if (!types.includes('Files') && !types.includes(ENTRY_DRAG_TYPE)) return false;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
              return true;
            },
            drop(e, v) {
              // ファイルツリーから落としたノート・ファイル → リンクを入れる
              const entryId = e.dataTransfer?.getData(ENTRY_DRAG_TYPE);
              if (entryId) {
                const handler = callbacks.current.onInsertEntry;
                e.preventDefault();
                if (!handler) return true;
                const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
                insertLater(v, () => handler(entryId), 'input.drop', pos, pos);
                return true;
              }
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
