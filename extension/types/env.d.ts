/// <reference types="wxt/client" />

interface ImportMetaEnv {
  readonly WXT_FIREBASE_API_KEY?: string;
  readonly WXT_FIREBASE_AUTH_DOMAIN?: string;
  readonly WXT_FIREBASE_PROJECT_ID?: string;
  readonly WXT_FIREBASE_APP_ID?: string;
  readonly WXT_GOOGLE_OAUTH_CLIENT_ID?: string;
  /** Optional manifest public key that pins the extension ID. */
  readonly WXT_EXTENSION_PUBLIC_KEY?: string;
  /** Origin of the PromptWise API, e.g. https://api.promptwise.app */
  readonly WXT_API_BASE_URL?: string;

  // Optional direct sponsorship. Leave empty to show no sponsored placement at all.
  /** Absolute https URL the sponsorship links to. */
  readonly WXT_SPONSORSHIP_URL?: string;
  /** Partner name, shown in the "Sponsored by …" label. */
  readonly WXT_SPONSORSHIP_NAME?: string;
  readonly WXT_SPONSORSHIP_HEADLINE?: string;
  readonly WXT_SPONSORSHIP_TEXT?: string;
  readonly WXT_SPONSORSHIP_CTA?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
