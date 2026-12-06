/**
 * API location for the extension.
 *
 * Set `WXT_API_BASE_URL` in `extension/.env` to the deployed backend origin.
 * The default points at the local development server.
 *
 * The same value drives the `host_permissions` entry in `wxt.config.ts`, so the
 * extension can only talk to this origin. It never gains access to other sites.
 */

const DEFAULT_API_BASE_URL = 'http://127.0.0.1:8000';

function normaliseBaseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

export const API_BASE_URL = normaliseBaseUrl(
  import.meta.env.WXT_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL,
);

/** Build an absolute API URL. `path` must start with a slash. */
export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}
