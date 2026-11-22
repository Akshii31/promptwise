/** Minimal Chrome extension API surface used by the PromptWise auth flow.

    Only the surface that does not require host permissions is declared here:
    - ``chrome.identity.launchWebAuthFlow`` / ``chrome.identity.getRedirectURL``
      (used for the Google OAuth implicit flow);
    - ``chrome.runtime.sendMessage`` / ``chrome.runtime.onMessage`` (auth state);
    - ``chrome.windows.create`` / ``chrome.windows.update`` / ``chrome.windows.getAll``
      (``chrome.windows`` works without the "tabs" permission).

    This keeps host permissions unnecessary: the extension only needs the
    "identity" permission to open Google's OAuth page and the "storage" + sidePanel
    permissions WXT already adds. Firebase does not need a host permission because
    only the public Firebase configuration is read from ``import.meta.env``.
*/

import type { FirebaseExtensionConfig } from "../lib/firebase-config";

interface AuthUser {
    uid: string;
    displayName: string | null;
    email: string | null;
    photoURL: string | null;
}

type Sender = {
    id: string;
    url?: string;
};

interface ChromeExtensionAPI {
    identity: {
        launchWebAuthFlow(
            options: {
                url: string;
                interactive?: boolean;
            },
            callback: (redirectUrl: string | undefined | null) => void,
        ): void;
        getRedirectURL(): string;
        lastError: Error | undefined;
    };
    runtime: {
        id: string;
        getURL(path: string): string;
        sendMessage(message: unknown): Promise<unknown>;
        lastError: Error | undefined;
        onMessage: {
            addListener(listener: (message: unknown, sender: Sender, sendResponse: (response?: unknown) => void) => boolean | Promise<boolean>): void;
            removeListener?(listener: (message: unknown, sender: Sender, sendResponse: (response?: unknown) => void) => boolean | Promise<boolean>): void;
        };
    };
    windows: {
        create(options: { url: string; type?: string; width?: number; height?: number; focused?: boolean }): Promise<{ id: number } | null>;
        update(id: number, options: { focused: boolean }): Promise<void>;
        getAll(): Promise<{ id: number }[]>;
        remove(id: number): Promise<void>;
        onRemoved: {
            addListener(callback: (id: number) => void): void;
            removeListener?(callback: (id: number) => void): void;
        };
    };
}

declare const chrome: ChromeExtensionAPI;
