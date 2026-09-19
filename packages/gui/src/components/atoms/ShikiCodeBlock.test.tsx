import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import ShikiCodeBlock from './ShikiCodeBlock';

const mocks = vi.hoisted(() => ({
  codeToHtml: vi.fn(),
  createHighlighter: vi.fn(),
}));

vi.mock('shiki', () => ({
  createHighlighter: mocks.createHighlighter,
}));

beforeEach(() => {
  mocks.codeToHtml.mockReset();
  mocks.createHighlighter.mockReset();
  mocks.codeToHtml.mockImplementation((code: string) => `<pre class="shiki-hl"><code>${code}</code></pre>`);
  mocks.createHighlighter.mockResolvedValue({ codeToHtml: mocks.codeToHtml });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ShikiCodeBlock', () => {
  it('shows the raw code before the highlighter resolves', () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    // Before the promise resolves, a plain pre is shown.
    expect(container.querySelector('pre code')).toHaveTextContent('const x = 42;');
    expect(container.querySelector('.shiki-hl')).not.toBeInTheDocument();
  });

  it('renders shiki highlighted output once ready', async () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(container.querySelector('.shiki-hl')).toHaveTextContent('const x = 42;');
  });

  it('resolves language aliases (js -> javascript) when calling shiki', async () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.codeToHtml).toHaveBeenCalledWith(
      'const x = 42;',
      expect.objectContaining({ lang: 'javascript', theme: 'github-dark' }),
    );
  });

  it('falls back to plain text when the language is not loadable', async () => {
    // First call (the requested language) throws; the fallback ('text') succeeds.
    mocks.codeToHtml.mockImplementationOnce(() => {
      throw new Error('Unknown language');
    });
    const { container } = render(<ShikiCodeBlock code={'some text'} lang="notareallang" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.codeToHtml).toHaveBeenLastCalledWith(
      'some text',
      expect.objectContaining({ lang: 'text', theme: 'github-dark' }),
    );
  });

  it('keeps the raw code if the highlighter fails to initialize', async () => {
    mocks.createHighlighter.mockRejectedValue(new Error('wasm init failed'));
    const { container } = render(<ShikiCodeBlock code={'const y = 1;'} lang="js" />);
    // No shiki output ever appears; the raw fallback remains.
    expect(container.querySelector('pre code')).toHaveTextContent('const y = 1;');
    expect(container.querySelector('.shiki-hl')).not.toBeInTheDocument();
  });

  it('shows a copy button in the raw fallback and copies the code', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    const button = screen.getByRole('button', { name: 'Copy code to clipboard' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith('const x = 42;');
  });

  it('keeps the copy button once shiki output is rendered', async () => {
    render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument(),
    );
    expect(document.querySelector('.shiki-hl')).toBeInTheDocument();
  });
});
