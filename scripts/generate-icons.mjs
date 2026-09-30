import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icons = path.join(root, 'packages/electron/assets/icons');
const source = path.join(icons, 'source.svg');
const pngSizes = [16, 24, 32, 48, 64, 128, 256, 512];

await fs.access(source);
await fs.mkdir(icons, { recursive: true });

const render = (size, background = undefined, safeArea = 0) => {
  const scaled = safeArea > 0 ? Math.max(1, Math.round(size * (1 - 2 * safeArea))) : size;
  const offset = safeArea > 0 ? Math.round(size * safeArea) : 0;
  let image = sharp(source).resize(scaled, scaled, { fit: 'inside' });
  if (safeArea > 0) {
    image = image.extend({ left: offset, right: offset, top: offset, bottom: offset, background: 'transparent' });
  }
  image = image.png({ compressionLevel: 9, withAlpha: !Boolean(background) });
  return Boolean(background) ? image.flatten(background) : image;
};

await render(32).toFile(path.join(icons, 'icon.png'));
await render(512, undefined, 0.1).toFile(path.join(icons, 'icon-transparent.png'));
await render(512, '#ffffff').toFile(path.join(icons, 'icon-background.png'));
await render(32).toFile(path.join(icons, 'favicon.png'));
await Promise.all(pngSizes.map((size) => render(size).toFile(path.join(icons, `${size}x${size}.png`))));

const ico = await pngToIco(pngSizes.filter((size) => [16, 24, 32, 48, 64, 128, 256].includes(size)).map((size) => path.join(icons, `${size}x${size}.png`)));
await fs.writeFile(path.join(icons, 'windows.ico'), ico);

if (process.platform === 'darwin') {
  const iconset = path.join(icons, 'lrd-chat.iconset');
  await fs.rm(iconset, { recursive: true, force: true });
  await fs.mkdir(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    await render(size, undefined, 0.1).toFile(path.join(iconset, `icon_${size}x${size}.png`));
    await render(size * 2, undefined, 0.1).toFile(path.join(iconset, `icon_${size}x${size}@2x.png`));
  }
  await execFileAsync('iconutil', ['-c', 'icns', iconset, '-o', path.join(icons, 'macos.icns')]);
  await fs.rm(iconset, { recursive: true, force: true });
} else {
  await fs.access(path.join(icons, 'macos.icns'));
}

console.log(`Generated icons in ${path.relative(root, icons)}`);
