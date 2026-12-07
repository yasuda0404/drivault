/**
 * 画面の設定(この端末のブラウザに保存する)。
 */
import { useSyncExternalStore } from 'react';

export interface Settings {
  /** 編集画面で、画像のリンクの下に画像を表示する */
  editorImages: boolean;
  /** 大きな写真を縮小してからアップロードする */
  shrinkImages: boolean;
  /** 縮小するときの長辺(px) */
  shrinkMaxPx: number;
}

export const SHRINK_SIZES = [1280, 1920, 2560, 3840] as const;

const DEFAULTS: Settings = { editorImages: true, shrinkImages: false, shrinkMaxPx: 2560 };
const KEY = 'drivault.settings';

function load(): Settings {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const o = v && typeof v === 'object' ? (v as Partial<Settings>) : {};
    return {
      editorImages: typeof o.editorImages === 'boolean' ? o.editorImages : DEFAULTS.editorImages,
      shrinkImages: typeof o.shrinkImages === 'boolean' ? o.shrinkImages : DEFAULTS.shrinkImages,
      shrinkMaxPx: SHRINK_SIZES.includes(o.shrinkMaxPx as (typeof SHRINK_SIZES)[number]) ? (o.shrinkMaxPx as number) : DEFAULTS.shrinkMaxPx,
    };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* 保存できなくても、このタブの中では効く */
  }
  for (const l of listeners) l();
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
