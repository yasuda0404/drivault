/**
 * 編集画面で、画像のリンクがある行の下にその画像を表示する(CodeMirror の拡張)。
 *
 * - リンクの文字はそのまま残し、行の下に画像を足すだけ(書き換えやすさを優先)
 * - コードブロックの中は対象にしない
 * - 部品は「参照+解決したファイルと版」が同じなら作り直さない(保存のたびにちらつかないように)
 * - 一覧が変わったとき(アップロードが済んだ・同期した)は refreshImages で解決し直す
 */
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { findImageRefs, type ImageRef } from '../markdown/image-path';
import type { Entry } from '../vault/db';
import { loadImage, NotSignedInError, type ImageClient } from '../vault/images';

export interface ImageResolver {
  resolve(ref: ImageRef): Entry | null;
  client(): ImageClient | null;
  /** サインインの状態が変わったら表示し直すための印 */
  signedIn: boolean;
}

/** 一覧やサインインの状態が変わったので、画像の解決をやり直す */
export const refreshImages = StateEffect.define<null>();

interface Item {
  ref: ImageRef;
  entry: Entry | null;
}

class ImagesWidget extends WidgetType {
  constructor(
    readonly items: readonly Item[],
    readonly key: string,
    readonly resolver: () => ImageResolver | null,
  ) {
    super();
  }

  override eq(other: ImagesWidget): boolean {
    return other.key === this.key;
  }

  override get estimatedHeight(): number {
    return 180;
  }

  override toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-inline-images';
    const state: DomState = { urls: [], destroyed: false };
    domStates.set(box, state);
    const client = this.resolver()?.client() ?? null;

    for (const { ref, entry } of this.items) {
      const item = document.createElement('span');
      item.className = 'cm-inline-image';
      box.append(item);
      const show = (src: string) => {
        const img = document.createElement('img');
        img.alt = ref.alt ?? ref.target;
        if (ref.width) img.style.width = `min(${ref.width}px, 100%)`;
        if (ref.height && ref.width) img.style.height = 'auto';
        img.onload = () => view.requestMeasure();
        img.onerror = () => {
          item.className = 'cm-inline-image cm-inline-image-message';
          item.textContent = `画像「${ref.target}」を表示できません`;
          view.requestMeasure();
        };
        if (ref.external) img.referrerPolicy = 'no-referrer';
        img.src = src;
        item.replaceChildren(img);
      };

      if (ref.external) {
        show(ref.target);
        continue;
      }
      if (!entry) {
        item.className = 'cm-inline-image cm-inline-image-message';
        item.textContent = `画像「${ref.target}」が見つかりません`;
        continue;
      }
      item.className = 'cm-inline-image cm-inline-image-message';
      item.textContent = `読み込み中… ${entry.name}`;
      loadImage(client, entry)
        .then((blob) => {
          if (state.destroyed) return;
          const url = URL.createObjectURL(blob);
          state.urls.push(url);
          item.className = 'cm-inline-image';
          show(url);
        })
        .catch((e: unknown) => {
          if (state.destroyed) return;
          item.textContent =
            e instanceof NotSignedInError ? `画像「${entry.name}」はサインインすると表示されます` : `画像「${entry.name}」を表示できません`;
          view.requestMeasure();
        });
    }
    return box;
  }

  override destroy(dom: HTMLElement): void {
    const state = domStates.get(dom);
    if (!state) return;
    state.destroyed = true;
    for (const u of state.urls) URL.revokeObjectURL(u);
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

interface DomState {
  urls: string[];
  destroyed: boolean;
}

const domStates = new WeakMap<HTMLElement, DomState>();

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

function build(state: EditorState, getResolver: () => ImageResolver | null): DecorationSet {
  const resolver = getResolver();
  const builder = new RangeSetBuilder<Decoration>();
  let fence: string | null = null;
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const f = FENCE.exec(line.text)?.[1];
    if (f) {
      if (!fence) fence = f[0] as string;
      else if (f[0] === fence) fence = null;
      continue;
    }
    if (fence || !line.text.includes('![')) continue;
    const refs = findImageRefs(line.text);
    if (!refs.length) continue;
    const items = refs.map((ref) => ({ ref, entry: ref.external ? null : (resolver?.resolve(ref) ?? null) }));
    const key = JSON.stringify([
      resolver?.signedIn ?? false,
      items.map((i) => [i.ref, i.entry ? `${i.entry.id}@${i.entry.revision ?? ''}` : null]),
    ]);
    builder.add(line.to, line.to, Decoration.widget({ widget: new ImagesWidget(items, key, getResolver), block: true, side: 1 }));
  }
  return builder.finish();
}

export function editorImages(getResolver: () => ImageResolver | null): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, getResolver),
    update(deco, tr) {
      if (tr.docChanged || tr.effects.some((e) => e.is(refreshImages))) return build(tr.state, getResolver);
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [
    field,
    EditorView.baseTheme({
      '.cm-inline-images': { display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '4px 0 10px' },
      '.cm-inline-image img': { display: 'block', maxWidth: '100%', maxHeight: '360px', borderRadius: '4px' },
      '.cm-inline-image-message': { color: 'var(--muted)', fontSize: '12px' },
    }),
  ];
}
