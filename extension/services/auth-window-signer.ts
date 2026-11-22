import { GoogleAuthProvider } from "firebase/auth/web-extension";
import { signInWithCredential } from "firebase/auth/web-extension";
import type { FirebaseExtensionConfig } from "../lib/firebase-config";
import { AuthError } from "./auth-error";
import type { Auth, User } from "firebase/auth/web-extension";
import type { AuthUser } from "./auth-client";

export class AuthWindowSigner {
    constructor(private readonly auth: Auth, private readonly config: FirebaseExtensionConfig) {}

    async signInWithGoogle(): Promise<AuthUser> {
        const accessToken = await this.getGoogleAccessToken();
        const credential = GoogleAuthProvider.credential(null, accessToken);
        const userCredential = await signInWithCredential(this.auth, credential);
        return this.toAuthUser(userCredential.user);
    }

    private async getGoogleAccessToken(): Promise<string> {
        const redirectUri = chrome.identity.getRedirectURL();
        const responseUrl = await new Promise<string>((resolve, reject) => {
            chrome.identity.launchWebAuthFlow(
                {
                    url: this.buildAuthUrl(redirectUri),
                    interactive: true,
                },
                (url) => {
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

    private toAuthUser(user: User): AuthUser {
        return {
            uid: user.uid,
            displayName: user.displayName ?? null,
            email: user.email ?? null,
            photoURL: user.photoURL ?? null,
        };
    }
}
