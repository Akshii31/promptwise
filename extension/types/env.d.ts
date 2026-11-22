/// <reference types="wxt/client" />

interface ImportMetaEnv {
    readonly WXT_FIREBASE_API_KEY?: string;
    readonly WXT_FIREBASE_AUTH_DOMAIN?: string;
    readonly WXT_FIREBASE_PROJECT_ID?: string;
    readonly WXT_FIREBASE_APP_ID?: string;
    readonly WXT_GOOGLE_OAUTH_CLIENT_ID?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
