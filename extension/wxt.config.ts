import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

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
    // `storage` is the only capability the UI needs (theme + local settings).
    // No host permissions: PromptWise never reads or modifies other sites.
    permissions: ['storage', 'identity', 'windows'],
    action: {
      default_title: 'PromptWise',
    },
  },
});
