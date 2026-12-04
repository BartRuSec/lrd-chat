import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import McpServerRow from './McpServerRow';
import type { McpServerView, McpServerStatus } from '../../types';

const makeServer = (over: Partial<McpServerView> = {}): McpServerView => ({
  id: 'srv1',
  name: 'File server',
  type: 'stdio',
  command: 'node',
  enabled: true,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  ...over,
});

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

  it('shows the no-files badge only for a server barred from attachments', () => {
    const { utils } = renderRow(makeServer({ allowAttachments: false }));
    expect(screen.getByTestId('mcp-nofiles-badge-srv1')).toBeVisible();
    expect(screen.getByTestId('mcp-nofiles-badge-srv1').querySelector('svg')).toBeTruthy();
    expect(screen.getByLabelText('Attachments: File server')).toBeVisible();
    utils.unmount();

    renderRow(makeServer({ allowAttachments: true }));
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

  it('shows the full error in a tooltip on the (warning-colored) retry button, with no inline caption', async () => {
    const { utils } = renderRow(
      makeServer(),
      { serverId: 'srv1', status: 'error', error: 'fetch failed (connect ECONNREFUSED 192.168.1.4:7123)' },
    );
    expect(screen.queryByTestId('mcp-error-caption')).toBeNull();
    const retry = screen.getByLabelText('Retry File server');
    expect(retry.className).toContain('colorWarning');
    fireEvent.mouseOver(retry);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('connect ECONNREFUSED 192.168.1.4:7123');
    utils.unmount();

    renderRow();
    expect(screen.queryByLabelText('Retry File server')).toBeNull();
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

  describe('certificate trust actions', () => {
    const pinned = 'a'.repeat(64);
    const presented = 'b'.repeat(64);

    it('a cert change shows both keys; Accept sends the key that was displayed', () => {
      const onAcceptCert = vi.fn();
      const onRejectCert = vi.fn();
      render(
        <McpServerRow
          server={makeServer({ type: 'http' })}
          status={{ serverId: 'srv1', status: 'error', error: 'changed', certChange: { pinned, presented } }}
          onToggleEnabled={vi.fn()}
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onAcceptCert={onAcceptCert}
          onRejectCert={onRejectCert}
        />,
      );
      expect(screen.getByTestId('mcp-cert-change')).toHaveTextContent(pinned);
      expect(screen.getByTestId('mcp-cert-change')).toHaveTextContent(presented);
      fireEvent.click(screen.getByRole('button', { name: 'Accept new certificate' }));
      expect(onAcceptCert).toHaveBeenCalledWith('srv1', presented);
      fireEvent.click(screen.getByRole('button', { name: 'Reject (disable server)' }));
      expect(onRejectCert).toHaveBeenCalledWith('srv1');
    });

    it('an untrusted certificate offers "Trust and pin"', () => {
      const onTrustCert = vi.fn();
      render(
        <McpServerRow
          server={makeServer({ type: 'http' })}
          status={{ serverId: 'srv1', status: 'error', error: 'not trusted', tlsUntrusted: true }}
          onToggleEnabled={vi.fn()}
          onRetry={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onTrustCert={onTrustCert}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Trust and pin this certificate' }));
      expect(onTrustCert).toHaveBeenCalledWith('srv1');
    });

    it('shows neither action on a healthy row', () => {
      renderRow();
      expect(screen.queryByTestId('mcp-cert-change')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Trust and pin this certificate' })).toBeNull();
    });
  });
});
