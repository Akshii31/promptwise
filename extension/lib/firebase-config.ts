/** Firebase and Google OAuth environment configuration for the extension.

PromptWise loads its Firebase configuration at build time from variables prefixed
with ``WXT_``, which are replaced into the bundle. These are the public Firebase
values below plus the public OAuth client ID that Google provides for the
extension. Nothing in this file is a secret; the service account JSON that the
backend uses is never shipped with the extension.

Add the real values to ``extension/.env`` (git-ignored) before building:
    WXT_FIREBASE_API_KEY=...
    WXT_FIREBASE_AUTH_DOMAIN=...
    WXT_FIREBASE_PROJECT_ID=...
    WXT_FIREBASE_APP_ID=...
    WXT_GOOGLE_OAUTH_CLIENT_ID=...
*/

export interface FirebaseExtensionConfig {
    apiKey: string;
    authDomain: string;
    projectId: string;
    appId: string;
    googleOAuthClientId: string;
}

/**
 * Empty configuration, used only as the shape for a build with no `.env` values.
 *
 * There are deliberately no placeholder defaults: a fake API key would make
 * `isFirebaseConfigured` return true and ship a sign-in button that could never work.
 * An unconfigured build must be detectable, so every field starts empty.
 */
export const EMPTY_FIREBASE_CONFIG: FirebaseExtensionConfig = {
    apiKey: "",
    authDomain: "",
    projectId: "",
    appId: "",
    googleOAuthClientId: "",
};

export function isFirebaseConfigured(config: FirebaseExtensionConfig): boolean {
    return (
        config.apiKey.length > 0 &&
        config.authDomain.length > 0 &&
        config.projectId.length > 0 &&
        config.appId.length > 0 &&
        config.googleOAuthClientId.length > 0
    );
}

export function loadFirebaseConfig(): FirebaseExtensionConfig {
    const config: FirebaseExtensionConfig = {
        apiKey: import.meta.env.WXT_FIREBASE_API_KEY ?? "",
        authDomain: import.meta.env.WXT_FIREBASE_AUTH_DOMAIN ?? "",
        projectId: import.meta.env.WXT_FIREBASE_PROJECT_ID ?? "",
        appId: import.meta.env.WXT_FIREBASE_APP_ID ?? "",
        googleOAuthClientId: import.meta.env.WXT_GOOGLE_OAUTH_CLIENT_ID ?? "",
    };
    return config;
}
