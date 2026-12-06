import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';
import { loadEnv } from 'vite';

const DEFAULT_API_BASE_URL = 'http://127.0.0.1:8000';

/**
 * The API origin drives both the client (`lib/api.ts`) and `host_permissions`, so the
 * extension can reach that origin and nothing else.
 *
 * WXT evaluates this file before it knows the build mode, so the value is read from
 * the plain env files (`loadEnv('')`) plus any real environment variables, with the
 * latter winning. That matches how Vite exposes WXT_* values to the bundle.
 */
function readApiBaseUrl(): string {
  const fromFiles = loadEnv('', process.cwd(), 'WXT_');
  return (process.env.WXT_API_BASE_URL || fromFiles.WXT_API_BASE_URL || DEFAULT_API_BASE_URL).trim();
}

/**
 * Optional manifest public key. When set, the extension ID is derived from this key
 * instead of the build folder's path, so the ID stays the same for every build and
 * machine. That matters because Google's OAuth client is bound to one extension ID.
 */
function readExtensionPublicKey(): string | undefined {
  const fromFiles = loadEnv('', process.cwd(), 'WXT_');
  const value = (process.env.WXT_EXTENSION_PUBLIC_KEY || fromFiles.WXT_EXTENSION_PUBLIC_KEY || '').trim();
  return value.length > 0 ? value : undefined;
}

function resolveApiOrigin(raw: string): string {
  let origin: string;
  try {
    origin = new URL(raw).origin;
  } catch {
    throw new Error(
      `WXT_API_BASE_URL is not a valid URL: "${raw}". Example: https://api.promptwise.app`,
    );
  }

  const isLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  if (!origin.startsWith('https://') && !isLocal) {
    throw new Error(
      `WXT_API_BASE_URL must use https, got "${origin}". ` +
        'Plain http is only allowed for localhost during development.',
    );
  }

  return origin;
}

const apiOrigin = resolveApiOrigin(readApiBaseUrl());
const extensionPublicKey = readExtensionPublicKey();

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'PromptWise',
    description:
      'Make prompts smarter, shorter and more token-efficient without losing what matters.',
    // `storage` keeps local settings; `identity` is required for
    // `chrome.identity.launchWebAuthFlow`, which is how the background worker runs the
    // Google OAuth redirect flow. The only host permission is the PromptWise API
    // itself: the extension never reads or modifies third-party sites.
    permissions: ['storage', 'identity'],
    host_permissions: [`${apiOrigin}/*`],
    // A Chrome extension's ID for an unpacked build is derived from its absolute path,
    // and a Google OAuth client of type "Chrome extension" is bound to one exact ID.
    // Pinning the public key keeps the ID stable when the project folder moves or when
    // a collaborator builds from a different directory, which would otherwise cause
    // `redirect_uri_mismatch` at sign-in. Set WXT_EXTENSION_PUBLIC_KEY to your published
    // key (from chrome://extensions, "Pack extension"); omit it for local builds.
    ...(extensionPublicKey ? { key: extensionPublicKey } : {}),
    action: {
      default_title: 'PromptWise',
    },
  },
});
