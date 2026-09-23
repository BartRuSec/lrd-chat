import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import MarqueeTitle from './MarqueeTitle';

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

describe('MarqueeTitle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the session name', () => {
    render(<MarqueeTitle name="My Session" isHovered={false} />);
    expect(screen.getByText('My Session')).toBeInTheDocument();
  });

  it('does not crash when ResizeObserver is undefined', () => {
    // jsdom has no ResizeObserver — the effect must bail out cleanly.
    render(<MarqueeTitle name="No RO" isHovered />);
    expect(screen.getByText('No RO')).toBeInTheDocument();
  });

  it('has no marquee animation when not hovered', () => {
    render(<MarqueeTitle name="Static" isHovered={false} />);
    const text = screen.getByText('Static');
    expect(rulesFor(text).some((r) => r.includes('animation:none'))).toBe(true);
    expect(rulesFor(text).some((r) => r.includes('animation:lrd-chat-marquee'))).toBe(false);
  });

  it('applies the marquee animation when hovered and the text overflows', () => {
    let callback: ((entries: ResizeObserverEntry[]) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: ResizeObserverEntry[]) => void) {
          callback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<MarqueeTitle name="Very long session name" isHovered />);
    const text = screen.getByText('Very long session name') as HTMLElement;
    const container = text.parentElement as HTMLElement;
    Object.defineProperty(container, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(text, 'scrollWidth', { value: 150, configurable: true });
    act(() => {
      callback?.([{ target: container } as unknown as ResizeObserverEntry]);
    });
    expect(rulesFor(text).some((r) => r.includes('animation:lrd-chat-marquee'))).toBe(true);
  });

  it('reports overflow via onOverflowChange as the measured overflow changes', () => {
    let callback: ((entries: ResizeObserverEntry[]) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: ResizeObserverEntry[]) => void) {
          callback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const onOverflowChange = vi.fn();
    render(<MarqueeTitle name="Very long session name" isHovered onOverflowChange={onOverflowChange} />);
    const text = screen.getByText('Very long session name') as HTMLElement;
    const container = text.parentElement as HTMLElement;

    Object.defineProperty(container, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(text, 'scrollWidth', { value: 150, configurable: true });
    act(() => {
      callback?.([{ target: container } as unknown as ResizeObserverEntry]);
    });
    expect(onOverflowChange).toHaveBeenLastCalledWith(true);

    Object.defineProperty(text, 'scrollWidth', { value: 100, configurable: true });
    act(() => {
      callback?.([{ target: container } as unknown as ResizeObserverEntry]);
    });
    expect(onOverflowChange).toHaveBeenLastCalledWith(false);
  });
});
