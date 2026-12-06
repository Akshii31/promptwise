/**
 * Sponsored placements.
 *
 * Chrome Web Store rules for ads in extensions:
 *  - AdSense (and similar web ad networks) may not serve ads inside an extension.
 *  - Ads may not be injected into pages or opened without the user acting.
 *  - Ads must be clearly labelled and must be removable by the user.
 *
 * So this is a *direct* sponsorship slot: one partner, chosen by the developer and
 * linked from a fixed build-time value. There is no third-party ad script, no remote
 * config, and no tracking call. Until a partner is configured, nothing renders.
 *
 * Prompt text is never read, sent, or used for targeting here. The placement is static.
 */

export type Sponsorship = {
  /** Partner name, shown as the "Sponsored by …" label. */
  sponsor: string;
  headline: string;
  supportingText: string;
  /** Absolute https URL. The only place a click can go. */
  href: string;
  /** Text on the link, e.g. "Try it free". */
  callToAction: string;
};

/**
 * The active sponsorship, or null. Set `WXT_SPONSORSHIP_URL` and rebuild to enable —
 * deliberately not remote, so the extension makes no network request to decide what to
 * show and a compromised config cannot swap in an unexpected destination at runtime.
 */
export function getSponsorship(): Sponsorship | null {
  const configured = import.meta.env.WXT_SPONSORSHIP_URL?.trim();
  const sponsor = import.meta.env.WXT_SPONSORSHIP_NAME?.trim();
  if (!configured || !sponsor) return null;

  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return null;
  }
  // Refuse anything that is not a plain https link: no javascript:, no data:, no http.
  if (url.protocol !== 'https:') return null;

  return {
    sponsor,
    headline: import.meta.env.WXT_SPONSORSHIP_HEADLINE?.trim() || 'A word from our sponsor',
    supportingText:
      import.meta.env.WXT_SPONSORSHIP_TEXT?.trim() || 'Supporting free AI tooling.',
    href: url.toString(),
    callToAction: import.meta.env.WXT_SPONSORSHIP_CTA?.trim() || 'Learn more',
  };
}

const DISMISSED_KEY = 'promptwise.sponsorship.dismissed';

/** Whether the user has dismissed sponsored placements. Defaults to dismissed-on-error. */
export function isSponsorshipDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(DISMISSED_KEY) === 'true';
  } catch {
    return true;
  }
}

/** Remember that the user turned sponsored placements off. */
export function dismissSponsorship(): void {
  try {
    globalThis.localStorage?.setItem(DISMISSED_KEY, 'true');
  } catch {
    // Storage unavailable: the placement stays hidden for this session only.
  }
}
