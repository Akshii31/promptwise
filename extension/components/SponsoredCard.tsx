import { useState } from 'react';
import {
  dismissSponsorship,
  getSponsorship,
  isSponsorshipDismissed,
  type Sponsorship,
} from '@/lib/sponsorship';

type SponsoredCardProps = {
  /** Injected by tests so the placement can be exercised without env values. */
  sponsorship?: Sponsorship | null;
  /** Start dismissed (tests, or a user who already opted out). */
  initiallyDismissed?: boolean;
};

/**
 * A single, clearly labelled sponsored placement.
 *
 * Rules it follows, all required by the Chrome Web Store:
 *  - labelled "Sponsored" before the partner name, so it cannot be mistaken for
 *    PromptWise's own content;
 *  - opened only when the user clicks, in a new tab, with `rel="noopener noreferrer"`;
 *  - dismissible, and the dismissal is remembered;
 *  - static: no remote ad script, no per-user targeting, and no prompt text involved.
 *
 * It renders nothing when no sponsorship is configured, so an unsponsored build shows
 * no empty box.
 */
export function SponsoredCard({
  sponsorship,
  initiallyDismissed = false,
}: SponsoredCardProps) {
  const [dismissed, setDismissed] = useState(
    () => initiallyDismissed || isSponsorshipDismissed(),
  );

  const active = sponsorship === undefined ? getSponsorship() : sponsorship;
  if (!active || dismissed) return null;

  const handleDismiss = () => {
    dismissSponsorship();
    setDismissed(true);
  };

  return (
    <aside
      aria-label="Sponsored"
      className="relative mt-3 rounded-xl border border-line bg-surface px-3.5 py-3 pr-8"
    >
      <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-ink-muted">
        Sponsored · {active.sponsor}
      </p>

      <p className="mt-1 text-[12px] font-semibold leading-snug text-ink">
        {active.headline}
      </p>
      <p className="mt-0.5 text-[11px] leading-relaxed text-ink-muted">
        {active.supportingText}
      </p>

      <a
        href={active.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="mt-2 inline-flex text-[11px] font-semibold text-brand underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        {active.callToAction}
      </a>

      <button
        type="button"
        onClick={handleDismiss}
        // Labelled with the partner name so a screen-reader user knows exactly what
        // disappears, rather than a generic "close".
        aria-label={`Hide the ${active.sponsor} sponsored placement`}
        className="absolute right-2 top-2 inline-flex h-5 w-5 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3 w-3">
          <path
            d="M4 4l8 8M12 4l-8 8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </aside>
  );
}
