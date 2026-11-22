import type { FirebaseExtensionConfig } from "../lib/firebase-config";
import { isFirebaseConfigured } from "../lib/firebase-config";
import { getFirebaseAuth } from "../lib/firebase";
import { AuthClient } from "../services/auth-client";
import type { ChromeExtensionAPI } from "../types/global-chrome.d.ts";

declare const chrome: ChromeExtensionAPI;
declare function defineBackground(worker: () => void): void;

const BACKGROUND_CONFIG: FirebaseExtensionConfig = {
    apiKey: import.meta.env.WXT_FIREBASE_API_KEY ?? "",
    authDomain: import.meta.env.WXT_FIREBASE_AUTH_DOMAIN ?? "",
    projectId: import.meta.env.WXT_FIREBASE_PROJECT_ID ?? "",
    appId: import.meta.env.WXT_FIREBASE_APP_ID ?? "",
    googleOAuthClientId: import.meta.env.WXT_GOOGLE_OAUTH_CLIENT_ID ?? "",
};

const authClients = new Map<string, AuthClient>();
const windowTracker = new Map<number, AuthClient>();

function isBackgroundAuthConfigured(): boolean {
    return isFirebaseConfigured(BACKGROUND_CONFIG);
}

async function getBackgroundAuthClient(): Promise<AuthClient | null> {
    if (!isBackgroundAuthConfigured()) {
        return null;
    }
    let client = authClients.get(chrome.runtime.id);
    if (!client) {
        client = new AuthClient(BACKGROUND_CONFIG);
        client.init();
        authClients.set(chrome.runtime.id, client);
    }
    return client;
}

async function openAuthWindow(): Promise<{ id: number }> {
    const win = await chrome.windows.create({
        url: chrome.runtime.getURL("auth.html"),
        type: "popup",
        width: 420,
        height: 620,
        focused: true,
    });
    if (!win) {
        throw new Error("Could not create the Google sign-in window.");
    }
    return win;
}

async function focusAuthWindow(windowId: number): Promise<void> {
    try {
        await chrome.windows.update(windowId, { focused: true });
    } catch {
        // The window may already be closing; open a new one in the caller.
    }
}

async function closeAuthWindow(windowId: number): Promise<void> {
    const windows = await chrome.windows.getAll();
    const stillOpen = windows.some((win) => win.id === windowId);
    if (stillOpen) {
        await chrome.windows.remove(windowId);
    }
}

chrome.runtime.onMessage.addListener(
    async (message: unknown, _sender: unknown, sendResponse: (response?: unknown) => void): Promise<boolean> => {
        if (!message || typeof message !== "object" || message === null) {
            return false;
        }
        const msg = message as { type: string };
        if (typeof msg.type !== "string") {
            return false;
        }

        switch (msg.type) {
            case "promptwise.auth:start": {
                if (!isBackgroundAuthConfigured()) {
                    sendResponse?.({ ok: false, reason: "firebase_not_configured" });
                    return false;
                }
                openAuthWindow()
                    .then((win) => {
                        if (win) {
                            focusAuthWindow(win.id).finally(() => {
                                windowTracker.set(win.id, authClients.get(chrome.runtime.id)!);
                                sendResponse?.({ ok: true, windowId: win.id });
                            });
                        }
                    })
                    .catch((error: Error) => {
                        sendResponse?.({ ok: false, reason: error.message });
                    });
                return true;
            }

            case "promptwise.auth:stop": {
                const msg = message as { windowId?: number };
                const id = typeof msg.windowId === "number" ? msg.windowId : null;
                if (id !== null) {
                    closeAuthWindow(id).finally(() => {
                        windowTracker.delete(id);
                    });
                }
                return false;
            }

            case "promptwise.auth:state": {
                const client = await getBackgroundAuthClient();
                sendResponse?.({
                    ok: client !== null,
                    configured: client !== null,
                    user: client?.current ?? null,
                });
                return false;
            }

            default:
                return false;
        }
    },
);

chrome.windows.onRemoved.addListener((removedId: number) => {
    windowTracker.delete(removedId);
});

// The service worker stays alive while the auth window is open and awaits the
// user's result before closing it, so the interactive OAuth flow is not
// interrupted by service-worker lifetime. `defineBackground` is provided by
// WXT's generated types at build time; it is declared above so that the
// module compiles in the meantime.
export default defineBackground(() => {
    // The worker lives as long as the auth window is open.
});
