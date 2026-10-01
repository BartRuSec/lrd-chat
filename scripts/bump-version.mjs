import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bumpType = process.argv[2];

if (!['patch', 'minor', 'major'].includes(bumpType)) {
  console.error('Usage: pnpm version:bump <patch|minor|major>');
  process.exit(1);
}

const dirty = execSync('git status --porcelain', { cwd: root, encoding: 'utf-8' }).trim();
if (dirty) {
  console.error('Working tree is dirty — commit or stash your changes before bumping the version.');
  process.exit(1);
}

const packagePaths = ['package.json', 'packages/electron/package.json', 'packages/gui/package.json'].map((p) => path.join(root, p));

const rootPackage = JSON.parse(await fs.readFile(packagePaths[0], 'utf-8'));
const [major, minor, patch] = rootPackage.version.split('.').map(Number);
const newVersion =
  bumpType === 'major' ? `${major + 1}.0.0` : bumpType === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;

console.log(`Bumping version: ${rootPackage.version} -> ${newVersion}`);

for (const packagePath of packagePaths) {
  const pkg = JSON.parse(await fs.readFile(packagePath, 'utf-8'));
  pkg.version = newVersion;
  await fs.writeFile(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`  Updated: ${path.relative(root, packagePath)}`);
}

console.log('\nRunning release:verify...');
try {
  execSync('pnpm release:verify', { cwd: root, stdio: 'inherit' });
} catch {
  console.error(`\nrelease:verify failed — version files were updated but not committed. Fix the issue, then re-run, or 'git checkout -- .' to discard the bump.`);
  process.exit(1);
}

execSync(`git add ${packagePaths.map((p) => path.relative(root, p)).join(' ')}`, { cwd: root, stdio: 'inherit' });
execSync(`git commit -m "chore: bump version to ${newVersion}"`, { cwd: root, stdio: 'inherit' });
execSync(`git tag v${newVersion}`, { cwd: root, stdio: 'inherit' });

console.log(`\nVersion bumped to ${newVersion}. Next step:`);
console.log(`  git push && git push origin v${newVersion}`);
