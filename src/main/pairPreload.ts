import { contextBridge, ipcRenderer } from 'electron';

/** What the "Pair with a hub..." window may do: pair, or cancel. Nothing else of the app is reachable from it. */
contextBridge.exposeInMainWorld('fsPair', {
  connect: (input: { hubUrl: string; code: string; name: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pairWindow:connect', input),
  cancel: (): Promise<void> => ipcRenderer.invoke('pairWindow:cancel'),
});
