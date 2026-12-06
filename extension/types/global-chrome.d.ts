/** Minimal Chrome extension API surface used by the PromptWise auth flow.

    Only the surface the extension actually touches is declared here:
    - ``chrome.identity.launchWebAuthFlow`` / ``chrome.identity.getRedirectURL``
      (background worker only, for the Google OAuth redirect flow);
    - ``chrome.runtime.sendMessage`` / ``chrome.runtime.onMessage`` (auth messages
      between the worker and the popup / side panel).

    ``chrome.windows`` is deliberately absent: it existed only for the removed
    ``auth.html`` sign-in window, and no code uses it any more. Keeping it out of the
    types means an accidental reintroduction fails to compile.

    Firefox is not a target for sign-in: ``launchWebAuthFlow`` exists there, but the
    redirect URL differs, so the flow is Chrome-only by design.
*/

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
    };
    runtime: {
        id: string;
        getURL(path: string): string;
        sendMessage(message: unknown): Promise<unknown>;
        lastError: Error | undefined;
        onMessage: {
            addListener(
                listener: (
                    message: unknown,
                    sender: unknown,
                    sendResponse: (response?: unknown) => void,
                ) => boolean,
            ): void;
            removeListener?(
                listener: (
                    message: unknown,
                    sender: unknown,
                    sendResponse: (response?: unknown) => void,
                ) => boolean,
            ): void;
        };
    };
}

declare const chrome: ChromeExtensionAPI;
