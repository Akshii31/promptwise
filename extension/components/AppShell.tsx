import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';
import { SponsoredCard } from './SponsoredCard';

type AppShellProps = {
  children: ReactNode;
  /** `popup` is the compact toolbar surface; `sidepanel` fills the browser side panel. */
  surface?: 'popup' | 'sidepanel';
};

export function AppShell({ children, surface = 'popup' }: AppShellProps) {
  const isPopup = surface === 'popup';

  return (
    <div
      className={
        isPopup
          ? 'flex w-[380px] flex-col'
          : 'flex min-h-screen w-full flex-col'
      }
    >
      <header className="flex items-center gap-3 border-b border-line px-5 py-4">
        <BrandMark />
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-tight tracking-tight">PromptWise</p>
          <p className="text-[11px] leading-tight text-ink-muted">
            Smarter, shorter prompts
          </p>
        </div>
      </header>

      <main
        className={
          isPopup
            ? 'flex flex-1 flex-col px-5 py-4'
            : 'mx-auto flex w-full max-w-xl flex-1 flex-col px-6 py-8'
        }
      >
        {children}
      </main>

      <footer className="border-t border-line px-5 py-3">
        <p className="text-[11px] leading-relaxed text-ink-muted">
          PromptWise never stores your prompts.
        </p>
        {/*
          One labelled, dismissible placement in the roomier surface only. The popup is
          too small for an ad without crowding the editor. Nothing renders unless a
          partner is configured for the build.
        */}
        {!isPopup ? <SponsoredCard /> : null}
      </footer>
    </div>
  );
}
