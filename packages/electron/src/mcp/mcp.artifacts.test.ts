import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { outputCandidates, snapshotCandidates, detectProducedArtifacts } from './mcp.artifacts.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-artifacts-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const run = (args: Record<string, unknown>, write?: () => void) => {
  const candidates = outputCandidates(args);
  const before = snapshotCandidates(candidates);
  write?.();
  return detectProducedArtifacts(candidates, before);
};

describe('outputCandidates', () => {
  it('picks output-ish path arguments only', () => {
    expect(
      outputCandidates({
        input_file_path: '/tmp/in.docx',
        output_file_path: '/tmp/out.pdf',
        encoding: 'UTF-8',
      }),
    ).toEqual(['/tmp/out.pdf']);
  });

  it('ignores values that are not paths', () => {
    expect(outputCandidates({ output: 'just some prose, no slash' })).toEqual([]);
    expect(outputCandidates({ output: '' })).toEqual([]);
    expect(outputCandidates({ output: 42 })).toEqual([]);
    expect(outputCandidates({ output: '/tmp/a\nb' })).toEqual([]);
  });
});

describe('detectProducedArtifacts', () => {
  it('reports a file the tool created, with its inferred type', () => {
    const out = path.join(tmpDir, 'umowa.pdf');
    const produced = run({ input_file_path: '/tmp/in.docx', output_file_path: out }, () =>
      fs.writeFileSync(out, 'PDF BYTES'),
    );
    expect(produced).toHaveLength(1);
    expect(produced[0]).toMatchObject({ filename: 'umowa.pdf', mimeType: 'application/pdf', size: 9 });
  });

  it('does not claim a file that already existed and was not written', () => {
    const out = path.join(tmpDir, 'old.pdf');
    fs.writeFileSync(out, 'already here');
    expect(run({ output_file_path: out })).toEqual([]);
  });

  it('reports a pre-existing file that the tool overwrote', () => {
    const out = path.join(tmpDir, 'over.txt');
    fs.writeFileSync(out, 'v1');
    const produced = run({ output_file_path: out }, () => {
      fs.writeFileSync(out, 'v2');
      // mtime resolution can be coarse; force a distinct value.
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(out, future, future);
    });
    expect(produced).toHaveLength(1);
  });

  it('ignores a path the tool never wrote to', () => {
    expect(run({ output_file_path: path.join(tmpDir, 'never.pdf') })).toEqual([]);
  });

  it('ignores a directory and an oversized file', () => {
    expect(run({ output_file_path: tmpDir })).toEqual([]);
    const big = path.join(tmpDir, 'big.bin');
    const produced = run({ output_file_path: big }, () => {
      fs.writeFileSync(big, Buffer.alloc(26 * 1024 * 1024));
    });
    expect(produced).toEqual([]);
  });

  it('reports nothing when the tool took no output argument', () => {
    expect(run({ input_file_path: '/tmp/in.pdf' })).toEqual([]);
  });
});
