import { useSyncExternalStore } from 'react';
import { Saver, type SaveState } from '../vault/saver';
import { authStatus, driveClient } from './auth-store';

/** アプリ全体で 1 つの保存係。サインインしていなければ保存を「待機」にする */
export const saver = new Saver(() => (authStatus() === 'signed-in' ? driveClient() : null));

const subscribe = (l: () => void) => saver.subscribe(l);

export function useSaveState(id: string): SaveState | undefined {
  return useSyncExternalStore(subscribe, () => saver.state(id));
}
