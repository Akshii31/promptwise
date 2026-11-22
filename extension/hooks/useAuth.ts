import { useEffect, useState, useCallback } from "react";
import { AuthClient, type AuthUser } from "../services/auth-client";
import { AuthError } from "../services/auth-error";

export type AuthStatus = "initializing" | "signed-out" | "signed-in" | "error";

export interface AuthState {
    status: AuthStatus;
    user: AuthUser | null;
    message: string | null;
    isSigningIn: boolean;
    signInWithGoogle: () => Promise<void>;
    signOut: () => Promise<void>;
}

function toAuthUser(user: any): AuthUser | null {
    if (!user) {
        return null;
    }
    return {
        uid: user.uid,
        displayName: user.displayName ?? null,
        email: user.email ?? null,
        photoURL: user.photoURL ?? null,
    };
}

export function useAuth(): AuthState {
    const [state, setState] = useState<AuthState>({
        status: "initializing",
        user: null,
        message: null,
        isSigningIn: false,
        signInWithGoogle: async () => {},
        signOut: async () => {},
    });

    useEffect(() => {
        const client = new AuthClient({
            apiKey: import.meta.env.WXT_FIREBASE_API_KEY ?? "",
            authDomain: import.meta.env.WXT_FIREBASE_AUTH_DOMAIN ?? "",
            projectId: import.meta.env.WXT_FIREBASE_PROJECT_ID ?? "",
            appId: import.meta.env.WXT_FIREBASE_APP_ID ?? "",
            googleOAuthClientId: import.meta.env.WXT_GOOGLE_OAuth_CLIENT_ID ?? "",
        });
        client.init();

        const listener = (user: AuthUser | null) => {
            setState((prev) => ({ ...prev, user, status: user ? "signed-in" : "signed-out" }));
        };

        client.addListener(listener);
        listener(client.current);

        setState((prev) => ({
            ...prev,
            signInWithGoogle: async () => {
                setState((prev) => ({ ...prev, isSigningIn: true, message: "Setting up Google sign-in…" }));
                try {
                    await client.signInWithGoogle();
                    setState((prev) => ({ ...prev, isSigningIn: false, message: null }));
                } catch (error) {
                    const message = error instanceof AuthError ? error.message : "Google sign-in failed.";
                    setState((prev) => ({ ...prev, isSigningIn: false, message }));
                }
            },
            signOut: async () => {
                setState((prev) => ({ ...prev, isSigningIn: true, message: "Signing out…" }));
                try {
                    await client.signOut();
                    setState((prev) => ({ ...prev, isSigningIn: false, message: null }));
                } catch {
                    setState((prev) => ({ ...prev, isSigningIn: false, message: "Sign-out failed." }));
                }
            },
        }));


    }, []);

    return state;
}
