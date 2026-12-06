/**
 * The sponsored placement has to satisfy Chrome Web Store rules, so that is what these
 * tests check: it is labelled, it is dismissible, it never opens itself, and it is
 * absent when nothing is configured.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SponsoredCard } from '@/components/SponsoredCard';
import { getSponsorship, isSponsorshipDismissed, type Sponsorship } from '@/lib/sponsorship';

const SPONSOR: Sponsorship = {
  sponsor: 'Acme Labs',
  headline: 'Acme Desktop search',
  supportingText: 'Find any file in milliseconds.',
  href: 'https://acme.example/promptwise',
  callToAction: 'Learn more',
};

beforeEach(() => {
  globalThis.localStorage?.clear();
});

afterEach(() => {
  globalThis.localStorage?.clear();
});

describe('SponsoredCard', () => {
  it('renders nothing when no sponsorship is configured', () => {
    const { container } = render(<SponsoredCard sponsorship={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('labels the placement as sponsored before the partner name', () => {
    render(<SponsoredCard sponsorship={SPONSOR} />);

    const aside = screen.getByRole('complementary', { name: 'Sponsored' });
    expect(aside).toHaveTextContent(/sponsored/i);
    expect(aside).toHaveTextContent('Acme Labs');
  });

  it('links out only on click, in a new tab, without leaking the referrer', () => {
    render(<SponsoredCard sponsorship={SPONSOR} />);

    const link = screen.getByRole('link', { name: 'Learn more' });
    expect(link).toHaveAttribute('href', 'https://acme.example/promptwise');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    for (const attribute of link.getAttributeNames()) {
      expect(attribute.startsWith('on')).toBe(false);
    }
  });

  it('can be dismissed, and stays dismissed for next time', async () => {
    const user = userEvent.setup();
    render(<SponsoredCard sponsorship={SPONSOR} />);

    await user.click(screen.getByRole('button', { name: /hide the acme labs/i }));

    expect(screen.queryByRole('complementary', { name: 'Sponsored' })).not.toBeInTheDocument();
    expect(isSponsorshipDismissed()).toBe(true);
  });

  it('rejects a non-https destination rather than linking to it', () => {
    vi.stubEnv('WXT_SPONSORSHIP_URL', 'javascript:alert(1)');
    vi.stubEnv('WXT_SPONSORSHIP_NAME', 'Shady Co');

    expect(getSponsorship()).toBeNull();

    vi.unstubAllEnvs();
  });

  it('rejects plain http as well', () => {
    vi.stubEnv('WXT_SPONSORSHIP_URL', 'http://acme.example');
    vi.stubEnv('WXT_SPONSORSHIP_NAME', 'Acme');

    expect(getSponsorship()).toBeNull();

    vi.unstubAllEnvs();
  });

  it('needs both a name and a url before showing anything', () => {
    vi.stubEnv('WXT_SPONSORSHIP_URL', 'https://acme.example');
    vi.stubEnv('WXT_SPONSORSHIP_NAME', '');

    expect(getSponsorship()).toBeNull();

    vi.unstubAllEnvs();
  });

  it('returns a fully populated placement for a valid configuration', () => {
    vi.stubEnv('WXT_SPONSORSHIP_URL', 'https://acme.example/p');
    vi.stubEnv('WXT_SPONSORSHIP_NAME', 'Acme');
    vi.stubEnv('WXT_SPONSORSHIP_HEADLINE', 'Try Acme');
    vi.stubEnv('WXT_SPONSORSHIP_TEXT', 'A short line.');
    vi.stubEnv('WXT_SPONSORSHIP_CTA', 'Visit');

    expect(getSponsorship()).toEqual({
      sponsor: 'Acme',
      headline: 'Try Acme',
      supportingText: 'A short line.',
      href: 'https://acme.example/p',
      callToAction: 'Visit',
    });

    vi.unstubAllEnvs();
  });
});
