import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import MarkdownRenderer from './MarkdownRenderer';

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

describe('MarkdownRenderer', () => {
  it('renders plain text as a paragraph', () => {
    render(<MarkdownRenderer content="Hello world" />);
    expect(screen.getByText('Hello world')).toBeInTheDocument();
  });

  it('renders bold and italic text', () => {
    render(<MarkdownRenderer content="**bold** and *italic*" />);
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('italic').tagName).toBe('EM');
  });

  it('renders headings', () => {
    render(<MarkdownRenderer content={'# Title\n\n## Subtitle'} />);
    expect(screen.getByText('Title').tagName).toBe('H1');
    expect(screen.getByText('Subtitle').tagName).toBe('H2');
  });

  it('renders inline code with distinct styling', () => {
    const { container } = render(<MarkdownRenderer content="Use `npm install` to run" />);
    const code = screen.getByText('npm install');
    expect(code.tagName).toBe('CODE');
    // Inline code is a bare <code>, not a highlighted block.
    expect(container.querySelector('.shiki-hl')).not.toBeInTheDocument();
  });

  it('highlights fenced code blocks with shiki when not streaming', async () => {
    const { container } = render(
      <MarkdownRenderer content={'```js\nconst a = 1;\n```'} />,
    );
    // Highlighting is async — wait for the shiki output to appear.
    await waitFor(() => expect(container.querySelector('.shiki-hl')).toBeInTheDocument());
    expect(mocks.createHighlighter).toHaveBeenCalled();
    expect(container.querySelector('.shiki-hl')).toHaveTextContent('const a = 1;');
  });

  it('renders fenced code blocks as plain (no shiki) while streaming', () => {
    const { container } = render(
      <MarkdownRenderer content={'```js\nconst a = 1;\n```'} streaming />,
    );
    // Shiki must not be invoked while streaming.
    expect(mocks.createHighlighter).not.toHaveBeenCalled();
    expect(container.querySelector('.shiki-hl')).not.toBeInTheDocument();
    // The raw code is still shown in a plain block.
    expect(container.querySelector('pre code')).toHaveTextContent('const a = 1;');
  });

  it('shows a copy button on text fences while streaming', () => {
    render(<MarkdownRenderer content={'```text\nplain stuff\n```'} streaming />);
    expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument();
  });

  it('shows a copy button on text fences when not streaming', async () => {
    render(<MarkdownRenderer content={'```text\nplain stuff\n```'} />);
    expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument();
    // Let the code block's highlighter resolve inside act.
    await act(async () => {});
  });

  it('renders GFM tables', () => {
    const { container } = render(
      <MarkdownRenderer content={'| A | B |\n|---|---|\n| 1 | 2 |'} />,
    );
    expect(container.querySelector('table')).toBeInTheDocument();
    expect(screen.getByText('A')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('renders GFM task lists', () => {
    const { container } = render(<MarkdownRenderer content={'- [ ] open task'} />);
    expect(container.querySelector('input[type="checkbox"]')).toBeInTheDocument();
    expect(screen.getByText('open task')).toBeInTheDocument();
  });

  it('renders links with a safe target', () => {
    const { container } = render(<MarkdownRenderer content={'[yaach](https://example.com)'} />);
    const link = screen.getByText('yaach');
    expect(link.tagName).toBe('A');
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(container.querySelector('a')).toBeInTheDocument();
  });

  it('renders unordered and ordered lists', () => {
    const { container } = render(
      <MarkdownRenderer content={'- one\n- two\n\n1. first\n2. second'} />,
    );
    expect(container.querySelector('ul')).toBeInTheDocument();
    expect(container.querySelector('ol')).toBeInTheDocument();
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.getByText('first')).toBeInTheDocument();
  });
});