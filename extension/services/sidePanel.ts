type SidePanelChromeApi = {
  sidePanel?: {
    open(options: { windowId: number }): Promise<void>;
  };
  windows?: {
    getCurrent(): Promise<{ id?: number }>;
  };
};

function getChromeApi(): SidePanelChromeApi | null {
  const candidate = (globalThis as { chrome?: SidePanelChromeApi }).chrome;
  return candidate ?? null;
}

/** True when the current browser exposes the side panel API used by the manifest. */
export function canOpenSidePanel(): boolean {
  const api = getChromeApi();
  return Boolean(api?.sidePanel?.open && api.windows?.getCurrent);
}

export type OpenSidePanelResult = { ok: true } | { ok: false; message: string };

/**
 * Chrome only allows `sidePanel.open` from a user gesture, so this runs straight
 * from the button click. It carries no prompt data.
 */
export async function openSidePanel(): Promise<OpenSidePanelResult> {
  const api = getChromeApi();

  if (!api?.sidePanel?.open || !api.windows?.getCurrent) {
    return {
      ok: false,
      message: 'This browser cannot open the side panel. Open it from the browser’s panel menu.',
    };
  }

  try {
    const currentWindow = await api.windows.getCurrent();
    if (typeof currentWindow?.id !== 'number') {
      return {
        ok: false,
        message: 'Chrome did not identify this window. Open the panel from the browser menu.',
      };
    }

    await api.sidePanel.open({ windowId: currentWindow.id });
    return { ok: true };
  } catch {
    return {
      ok: false,
      message: 'Chrome blocked the side panel request. Open it from the browser’s panel menu.',
    };
  }
}
