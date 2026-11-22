import { initializeApp } from "firebase/app";
import type { FirebaseApp } from "firebase/app";
import {
    getAuth,
    indexedDBLocalPersistence,
    initializeAuth,
} from "firebase/auth/web-extension";
import type { Auth } from "firebase/auth/web-extension";
import { isFirebaseConfigured } from "./firebase-config";
import type { FirebaseExtensionConfig } from "./firebase-config";

let app: FirebaseApp | null = null;
let auth: Auth | null = null;

export function getFirebaseApp(config: FirebaseExtensionConfig): FirebaseApp {
    if (app) {
        return app;
    }
    if (!isFirebaseConfigured(config)) {
        throw new FirebaseConfigurationError(
            "Firebase is not configured. Add WXT_FIREBASE_* and WXT_GOOGLE_OAUTH_CLIENT_ID to extension/.env and rebuild.",
        );
    }
    app = initializeApp({
        apiKey: config.apiKey,
        authDomain: config.authDomain,
        projectId: config.projectId,
        appId: config.appId,
    });
    return app;
}

export function getFirebaseAuth(config: FirebaseExtensionConfig): Auth {
    if (auth) {
        return auth;
    }
    const firebaseApp = getFirebaseApp(config);
    auth = initializeAuth(firebaseApp, { persistence: indexedDBLocalPersistence });
    return auth;
}

export { isFirebaseConfigured } from "./firebase-config";

export class FirebaseConfigurationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "FirebaseConfigurationError";
    }
}
