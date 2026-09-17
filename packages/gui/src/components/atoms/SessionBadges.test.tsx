import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import SessionBadges from './SessionBadges';

/**
 * MUI `sx` styles land in injected emotion `<style>` sheets, not inline
 * styles — so read the css rules targeting the element's emotion classes.
 */
const rulesFor = (el: Element): string[] => {
  const css = Array.from(document.querySelectorAll('style'))
    .map((s) => s.textContent ?? '')
    .join(' } ')
    .replace(/\s+/g, ' ');
  const classes = Array.from(el.classList).filter((c) => c.startsWith('css-'));
  return css.split('}').filter((rule) => classes.some((c) => rule.includes(c)));
};

describe('SessionBadges', () => {
  it('shows the active-generating icon only when isActiveGenerating', () => {
    const { container, rerender } = render(
      <SessionBadges isActiveGenerating={false} isBackgroundGenerating={false} hasPendingResponse={false} />,
    );
    expect(container.querySelector('[data-testid="SyncAltIcon"]')).toBeNull();
    rerender(<SessionBadges isActiveGenerating isBackgroundGenerating={false} hasPendingResponse={false} />);
    expect(container.querySelector('[data-testid="SyncAltIcon"]')).not.toBeNull();
  });

  it('shows the background-generating (blue) icon only when isBackgroundGenerating', () => {
    const { container } = render(
      <SessionBadges isActiveGenerating={false} isBackgroundGenerating hasPendingResponse={false} />,
    );
    const bg = container.querySelector('[data-testid="SyncAltIcon"]');
    expect(bg).not.toBeNull();
    expect(rulesFor(bg as Element).some((r) => r.includes('color:#1976d2'))).toBe(true);
  });

  it('shows the green pending dot only when hasPendingResponse', () => {
    const { container, rerender } = render(
      <SessionBadges isActiveGenerating={false} isBackgroundGenerating={false} hasPendingResponse={false} />,
    );
    const findDot = (): Element | null =>
      Array.from(container.querySelectorAll('div')).find(
        (d) => Array.from(d.classList).some((c) => c.startsWith('css-')),
      ) ?? null;
    expect(findDot()).toBeNull();
    rerender(<SessionBadges isActiveGenerating={false} isBackgroundGenerating={false} hasPendingResponse />);
    const dot = findDot();
    expect(dot).not.toBeNull();
    expect(rulesFor(dot as Element).some((r) => r.includes('background-color:#4caf50'))).toBe(true);
  });

  it('renders nothing when all flags are false', () => {
    const { container } = render(
      <SessionBadges isActiveGenerating={false} isBackgroundGenerating={false} hasPendingResponse={false} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
