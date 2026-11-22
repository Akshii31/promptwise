import "./auth.css";
import type { ChromeExtensionAPI } from "../../types/global-chrome.d.ts";

import { loadFirebaseConfig } from "../../lib/firebase-config";
import { getFirebaseAuth } from "../../lib/firebase";
import { AuthWindowSigner } from "../../services/auth-window-signer";

declare const chrome: ChromeExtensionAPI;

const config = loadFirebaseConfig();
const auth = getFirebaseAuth(config);

function show(message: string, substep = ""): void {
    const container = document.getElementById("auth-status");
    if (!container) {
        return;
    }
    container.innerHTML = `
      <div class="auth-card">
        <p class="auth-status" role="status">${message}</p>
        ${substep ? `<p class="auth-substep">${escapeHtml(substep)}</p>` : ""}
      </div>
    `;
}

function showErrors(errors: unknown): void {
    const container = document.getElementById("auth-status");
    if (!container) {
        return;
    }
    const messages = Array.isArray(errors) ? errors : [errors];
    container.innerHTML = `
      <div class="auth-card">
        <p class="auth-status auth-error" role="alert">Google sign-in failed.</p>
        ${messages
            .map((error) => {
                const message = error instanceof Error ? error.message : String(error);
                return `<p class="auth-substep">${escapeHtml(message)}</p>`;
            })
            .join("")}
      </div>
    `;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

async function completeGoogleSignIn(): Promise<void> {
    show("Setting up Google sign-in…", "Waiting for the Google sign-in page to open.");
    const signer = new AuthWindowSigner(auth, config);
    try {
        const user = await signer.signInWithGoogle();
        show("Signed in.");
        try {
            chrome.runtime.sendMessage({ type: "promptwise.auth:changed", user });
        } catch {
            // The background service worker may have gone idle while the user
            // typed their Google password.
        }
        window.close();
    } catch (error) {
        showErrors(error);
    }
}

const target = document.getElementById("auth-window") as HTMLElement;
target.addEventListener("DOMContentLoaded", () => {
    target.appendChild(document.createElement("h1")).textContent = "Sign in with Google";
    const button = document.createElement("button");
    button.id = "auth-button";
    button.type = "button";
    button.disabled = true;
    button.textContent = "Continue with Google";
    target.appendChild(button);

    const status = document.createElement("p");
    status.id = "auth-status";
    status.setAttribute("role", "status");
    target.appendChild(status);

    const footer = document.createElement("p");
    footer.className = "auth-footer";
    footer.textContent =
        "PromptWise reads only what you allow. Your prompts are never stored, and Google never receives them.";
    target.appendChild(footer);

    button.addEventListener("click", () => {
        button.disabled = true;
        button.textContent = "Setting up Google sign-in…";
        completeGoogleSignIn().catch((error) => {
            button.disabled = false;
            button.textContent = "Try again";
            showErrors(error);
        });
    });
});

// Hides the minimal page chrome so the auth flow fills the window.
document.documentElement.classList.add("auth-full");
