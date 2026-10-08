import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import ShikiCodeBlock from './ShikiCodeBlock';

const mocks = vi.hoisted(() => ({
  codeToHtml: vi.fn(),
  createHighlighter: vi.fn(),
  loadLanguage: vi.fn(),
}));

vi.mock('shiki', () => ({
  createHighlighter: mocks.createHighlighter,
}));

beforeEach(() => {
  mocks.codeToHtml.mockReset();
  mocks.createHighlighter.mockReset();
  mocks.loadLanguage.mockReset();
  mocks.codeToHtml.mockImplementation((code: string) => `<pre class="shiki-hl"><code>${code}</code></pre>`);
  mocks.loadLanguage.mockResolvedValue(undefined);
  mocks.createHighlighter.mockResolvedValue({
    codeToHtml: mocks.codeToHtml,
    loadLanguage: mocks.loadLanguage,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ShikiCodeBlock', () => {
  it('shows the raw code before the highlighter resolves', async () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    // Before the promise resolves, a plain pre is shown.
    expect(container.querySelector('pre code')).toHaveTextContent('const x = 42;');
    expect(container.querySelector('.shiki-hl')).not.toBeInTheDocument();
    // Let the highlighter resolve inside act so the late state update doesn't warn.
    await act(async () => {});
  });

  it('renders shiki highlighted output once ready', async () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="js" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(container.querySelector('.shiki-hl')).toHaveTextContent('const x = 42;');
  });

  it('loads the language on demand and passes the lowercased label to shiki', async () => {
    const { container } = render(<ShikiCodeBlock code={'const x = 42;'} lang="JS" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.loadLanguage).toHaveBeenCalledWith('js');
    expect(mocks.codeToHtml).toHaveBeenCalledWith(
      'const x = 42;',
      expect.objectContaining({ lang: 'js', theme: 'github-dark' }),
    );
  });

  it('falls back to plain text when the language cannot be loaded', async () => {
    // loadLanguage rejects for the requested language; the fallback ('text') is used.
    mocks.loadLanguage.mockRejectedValueOnce(new Error('Unknown language'));
    const { container } = render(<ShikiCodeBlock code={'some text'} lang="notareallang" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.codeToHtml).toHaveBeenLastCalledWith(
      'some text',
      expect.objectContaining({ lang: 'text', theme: 'github-dark' }),
    );
  });

  it('does not load a grammar for plain/special languages', async () => {
    const { container } = render(<ShikiCodeBlock code={'hello'} lang="text" />);
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.loadLanguage).not.toHaveBeenCalled();
    expect(mocks.codeToHtml).toHaveBeenCalledWith(
      'hello',
      expect.objectContaining({ lang: 'text', theme: 'github-dark' }),
    );
  });

  it('keeps the raw code if the highlighter fails to initialize', async () => {
    mocks.createHighlighter.mockRejectedValue(new Error('wasm init failed'));
    // The highlighter promise is cached per module — load a fresh copy so the
    // earlier tests' successful init isn't reused.
    vi.resetModules();
    const { default: FreshShikiCodeBlock } = await import('./ShikiCodeBlock');
    const { container } = render(<FreshShikiCodeBlock code={'const y = 1;'} lang="js" />);
    await act(async () => {});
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
