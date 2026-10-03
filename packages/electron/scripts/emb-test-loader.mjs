// Node has no idea what `@lrdchat/*` means — that alias only exists in
// tsconfig.base.json ("paths") for the TypeScript build. This loader hook
// lets this plain-Node diagnostic script import a real production module
// (`classification/embeddingClassifier.ts`) that uses the alias, without
// needing a build step.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@lrdchat/')) {
    const sub = specifier.slice('@lrdchat/'.length);
    const target = pathToFileURL(path.join(repoRoot, 'packages/shared/src', `${sub}.ts`)).href;
    return nextResolve(target, context);
  }
  return nextResolve(specifier, context);
}
