import { useState } from "react";
import { GoogleIcon } from "../icons/google-icon";
import { useAuth } from "../hooks/useAuth";

export function LoginScreen() {
    const auth = useAuth();
    const [remoteError, setRemoteError] = useState<string | null>(null);

    if (auth.status === "error") {
        return (
            <div className="login-card">
                <p className="login-error" role="alert">
                    {remoteError ?? auth.message}
                </p>
            </div>
        );
    }

    return (
        <div className="login-card">
            <p className="login-headline">Sign in to PromptWise</p>
            <p className="login-description">
                Use your Google account. PromptWise only uses it to identify you; your
                prompts are never stored, and the Google sign-in window never receives
                them.
            </p>
            <button
                type="button"
                className="login-button"
                onClick={auth.signInWithGoogle}
                disabled={auth.isSigningIn}
            >
                {auth.isSigningIn ? (
                    <>
                        <span className="spinner" aria-hidden="true" />
                        Signing in with Google…
                    </>
                ) : (
                    <>
                        <GoogleIcon aria-hidden={true} />
                        Continue with Google
                    </>
                )}
            </button>
        </div>
    );
}
