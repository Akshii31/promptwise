import type { FirebaseExtensionConfig } from "../lib/firebase-config";
import type { ChromeExtensionAPI } from "../types/global-chrome.d.ts";
import type {
    Auth as FirebaseAuth,
    User,
} from "firebase/auth/web-extension";
import { GoogleAuthProvider, signInWithCredential, signOut } from "firebase/auth/web-extension";
import { getFirebaseAuth } from "../lib/firebase";
import { AuthError } from "./auth-error";

declare const chrome: ChromeExtensionAPI;

export interface AuthUser {
    uid: string;
    displayName: string | null;
    email: string | null;
    photoURL: string | null;
}

export interface IndexedAuthUser extends AuthUser {
    refreshToken: string;
    emailVerified: boolean;
}

export interface AuthStateChangedCallback {
    (user: AuthUser | null): void;
}

export class AuthClient {
    private readonly config: FirebaseExtensionConfig;
    private readonly auth: FirebaseAuth;
    private currentUser: AuthUser | null = null;
    private listeners = new Set<AuthStateChangedCallback>();
    private suspended = 0;

    constructor(config: FirebaseExtensionConfig) {
        this.config = config;
        this.auth = getFirebaseAuth(config);
    }

    /** Start listening for auth state changes inside the extension (indexedDB persistence). */
    init(): void {
        this.auth.onAuthStateChanged((firebaseUser: User | null) => {
            const user = firebaseUser
                ? this.toAuthUser(firebaseUser)
                : null;
            this.currentUser = user;
            this.broadcast(user);
        });
    }

    /** Returns the current user, which may still be null until `init()` completes. */
    get current(): AuthUser | null {
        return this.currentUser;
    }

    onAuthStateChanged(listener: AuthStateChangedCallback): () => void {
        this.listeners.add(listener);
        // Capture the current state so listeners immediately see it.
        listener(this.currentUser);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private broadcast(user: AuthUser | null): void {
        try {
            chrome.runtime.sendMessage({ type: "promptwise.auth:changed", user });
        } catch (error) {
            // Broadcast is best-effort; the primary channel is onAuthStateChanged.
            console.debug("Auth broadcast dropped:", error);
        }
    }

    private toAuthUser(firebaseUser: IndexedAuthUser): AuthUser {
        return {
            uid: firebaseUser.uid,
            displayName: firebaseUser.displayName ?? null,
            email: firebaseUser.email ?? null,
            photoURL: firebaseUser.photoURL ?? null,
        };
    }

    async signInWithGoogle(): Promise<AuthUser> {
        this.suspended++;
        try {
            const credential = await this.signInWithCredential();
            const user = this.toAuthUser(credential);
            this.currentUser = user;
            this.broadcast(user);
            return user;
        } finally {
            this.suspended--;
        }
    }

    private async signInWithCredential(): Promise<IndexedAuthUser> {
        const credential = GoogleAuthProvider.credential(null, await this.getGoogleAccessToken());
        const userCredential = await signInWithCredential(this.auth, credential);
        const user = userCredential.user as IndexedAuthUser;
        user.refreshToken = (userCredential.user as IndexedAuthUser).refreshToken ?? "";
        user.emailVerified = (userCredential.user as IndexedAuthUser).emailVerified ?? false;
        return user;
    }

    private async getGoogleAccessToken(): Promise<string> {
        const redirectUri = chrome.identity.getRedirectURL();
        const responseUrl = await new Promise<string>((resolve, reject) => {
            chrome.identity.launchWebAuthFlow(
                {
                    url: this.buildAuthUrl(redirectUri),
                    interactive: true,
                },
                (url: string | undefined | null) => {
                    if (chrome.runtime.lastError) {
                        reject(new AuthError((chrome.runtime.lastError as Error).message));
                        return;
                    }
                    if (!url) {
                        reject(new AuthError("Signing in was cancelled."));
                        return;
                    }
                    resolve(url);
                },
            );
        });

        const params = new URLSearchParams(
            responseUrl.split("#")[1] ?? responseUrl.split("?")[1] ?? "",
        );
        const accessToken = params.get("access_token");
        if (!accessToken) {
            throw new AuthError("Google did not return an access token.");
        }
        return accessToken;
    }

    private buildAuthUrl(redirectUri: string): string {
        const params = new URLSearchParams({
            client_id: this.config.googleOAuthClientId,
            redirect_uri: redirectUri,
            response_type: "token",
            scope: "openid email profile",
            prompt: "select_account",
            include_granted_scopes: "true",
            state: crypto.randomUUID(),
        });
        return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }

    async signOut(): Promise<void> {
        await signOut(this.auth);
        this.currentUser = null;
        this.broadcast(null);
    }

    addListener(listener: AuthStateChangedCallback): () => void {
        return this.onAuthStateChanged(listener);
    }
}
