import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icons = path.join(root, 'packages/electron/assets/icons');
const expectedPngs = ['icon.png', 'icon-transparent.png', 'icon-background.png', 'favicon.png', ...[16, 24, 32, 48, 64, 128, 256, 512].map((size) => `${size}x${size}.png`)];
const required = [...expectedPngs, 'windows.ico', 'macos.icns', 'source.svg'];

for (const name of required) await fs.access(path.join(icons, name));
for (const name of expectedPngs) {
  const metadata = await sharp(path.join(icons, name)).metadata();
  if (metadata.width !== metadata.height || metadata.width < 16) throw new Error(`${name} is not a square icon`);
}
const ico = await fs.readFile(path.join(icons, 'windows.ico'));
if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error('windows.ico is not a valid ICO file');
const icns = await fs.readFile(path.join(icons, 'macos.icns'));
if (icns.toString('ascii', 0, 4) !== 'icns') throw new Error('macos.icns is not a valid ICNS file');
console.log(`Validated ${required.length} icon assets`);
