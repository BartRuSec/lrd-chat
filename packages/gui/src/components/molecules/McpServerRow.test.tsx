import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import McpServerRow from './McpServerRow';
import type { McpServer, McpServerStatus } from '../../types';

const makeServer = (over: Partial<McpServer> = {}): McpServer => ({
  id: 'srv1',
  name: 'File server',
  type: 'stdio',
  command: 'node',
  enabled: true,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  ...over,
});

/** MUI `sx`/`bgcolor` land in injected emotion sheets, not inline styles. */
const rulesFor = (el: Element): string[] => {
  const css = Array.from(document.querySelectorAll('style'))
    .map((s) => s.textContent ?? '')
    .join(' } ')
    .replace(/\s+/g, '');
  const classes = Array.from(el.classList).filter((c) => c.startsWith('css-'));
  return css.split('}').filter((rule) => classes.some((c) => rule.includes(c)));
};

const renderRow = (server = makeServer(), status: McpServerStatus = { serverId: 'srv1', status: 'connected' }) => {
  const onToggleEnabled = vi.fn();
  const onRetry = vi.fn();
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  const utils = render(
    <McpServerRow
      server={server}
      status={status}
      onToggleEnabled={onToggleEnabled}
      onRetry={onRetry}
      onEdit={onEdit}
      onDelete={onDelete}
    />,
  );
  return { utils, onToggleEnabled, onRetry, onEdit, onDelete };
};

describe('McpServerRow', () => {
  it('shows the name and type chip', () => {
    renderRow();
    expect(screen.getByText('File server')).toBeTruthy();
    expect(screen.getByText('stdio')).toBeTruthy();
  });

  it('sets data-status on the status dot', () => {
    renderRow();
    const dot = screen.getByTestId('mcp-status-dot-srv1');
    expect(dot).toHaveAttribute('data-status', 'connected');
  });

  it('colors the status dot per status (default theme palette)', () => {
    const cases: Array<[McpServerStatus['status'], string]> = [
      ['connected', 'background-color:#2e7d32'],
      ['connecting', 'background-color:#ed6c02'],
      ['error', 'background-color:#d32f2f'],
      ['disconnected', 'background-color:#bdbdbd'],
    ];
    for (const [status, needle] of cases) {
      const { container, unmount } = render(
        <McpServerRow
          server={makeServer()}
          status={{ serverId: 'srv1', status } as McpServerStatus}
          onToggleEnabled={vi.fn()}
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />,
      );
      const dot = container.querySelector('[data-testid="mcp-status-dot-srv1"]') as Element;
      expect(rulesFor(dot).some((r) => r.includes(needle))).toBe(true);
      unmount();
    }
  });

  it('shows env / apikey / no-files badges only per server fields', () => {
    const { utils } = renderRow(
      makeServer({ env: { A: '1', B: '2' }, apiKey: 'k', allowAttachments: false }),
    );
    expect(screen.getByTestId('mcp-env-badge-srv1')).toHaveTextContent('env: 2');
    expect(screen.getByTestId('mcp-apikey-badge-srv1')).toHaveTextContent('API key');
    expect(screen.getByTestId('mcp-nofiles-badge-srv1')).toBeVisible();
    expect(screen.getByTestId('mcp-nofiles-badge-srv1').querySelector('svg')).toBeTruthy();
    expect(screen.getByLabelText('Attachments: File server')).toBeVisible();
    utils.unmount();

    renderRow(makeServer({ allowAttachments: true }));
    expect(screen.queryByTestId('mcp-env-badge-srv1')).toBeNull();
    expect(screen.queryByTestId('mcp-apikey-badge-srv1')).toBeNull();
    expect(screen.queryByTestId('mcp-nofiles-badge-srv1')).toBeNull();
  });

  it('the enable switch calls onToggleEnabled with the new checked state', () => {
    const { onToggleEnabled } = renderRow(makeServer({ enabled: false }));
    fireEvent.click(screen.getByLabelText('Enable File server'));
    expect(onToggleEnabled).toHaveBeenCalledWith('srv1', true);
  });

  it('retry appears only on error and calls onRetry', () => {
    const { onRetry, utils: errorUtils } = renderRow(
      makeServer(),
      { serverId: 'srv1', status: 'error', error: 'spawn ENOENT' },
    );
    fireEvent.click(screen.getByLabelText('Retry File server'));
    expect(onRetry).toHaveBeenCalledWith('srv1');
    errorUtils.unmount();

    renderRow();
    expect(screen.queryByLabelText('Retry File server')).toBeNull();
  });

  it('edit and delete call their handlers', () => {
    const { onEdit, onDelete } = renderRow();
    fireEvent.click(screen.getByLabelText('Edit File server'));
    fireEvent.click(screen.getByLabelText('Delete File server'));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'srv1' }));
    expect(onDelete).toHaveBeenCalledWith('srv1');
  });

  it('shows the error caption when status is error with a message', () => {
    const { utils } = renderRow(
      makeServer(),
      { serverId: 'srv1', status: 'error', error: 'connect ECONNREFUSED' },
    );
    expect(screen.getByTestId('mcp-error-caption')).toHaveTextContent('connect ECONNREFUSED');
    utils.unmount();

    renderRow();
    expect(screen.queryByTestId('mcp-error-caption')).toBeNull();
  });

  it('truncates the name to a width-measured prefix when it overflows', () => {
    let roCallback: ((entries: unknown[]) => void) | undefined;
    class FakeRO {
      constructor(cb: (entries: unknown[]) => void) {
        roCallback = cb;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', FakeRO);

    const { utils } = renderRow(makeServer({ name: 'example' }));

    const nameEl = utils.container.querySelector('[data-testid="mcp-name-srv1"]') as HTMLElement;
    const measureEl = nameEl.querySelector('span[aria-hidden="true"]') as HTMLElement;
    Object.defineProperty(nameEl, 'clientWidth', { value: 40, configurable: true });
    Object.defineProperty(measureEl, 'scrollWidth', {
      get: () => (measureEl.textContent?.length ?? 0) * 10,
      configurable: true,
    });

    act(() => roCallback?.([]));

    expect(nameEl.textContent).toMatch(/^exam\u2026/);
    expect(nameEl.textContent).not.toBe('example');

    utils.unmount();
    vi.unstubAllGlobals();
  });
});
