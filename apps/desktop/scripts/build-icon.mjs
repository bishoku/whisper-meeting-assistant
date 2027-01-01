// Generate desktop assets from the same mark that appears in the catalog.
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'whisper-icon-'));
try {
  const mark = readFileSync('public/whisper.svg', 'utf8').replace(
    /^<svg[^>]*>|<\/svg>\s*$/g,
    '',
  );
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="tile" x2=".25" y2="1">
      <stop stop-color="#fff"/>
      <stop offset=".53" stop-color="#fafbff"/>
      <stop offset="1" stop-color="#e5e9ff"/>
    </linearGradient>
    <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="15"/>
    </filter>
    <path id="base" d="M512 100H400Q235 100 168 168T100 400V624Q100 789 168 856T400 924H624Q789 924 856 856T924 624V400Q924 235 856 168T624 100Z"/>
  </defs>
  <use href="#base" transform="translate(0 12)" fill="#172354" opacity=".28" filter="url(#shadow)"/>
  <use href="#base" fill="url(#tile)" stroke="#dce1f4" stroke-width="3"/>
  <g transform="translate(199 196) scale(.92)">${mark}</g>
</svg>`;
  const path = join(dir, 'desktop.svg');
  writeFileSync(path, icon);
  execFileSync('cargo', ['tauri', 'icon', path, '-o', dir]);
  for (const file of [
    'icon.icns',
    'icon.ico',
    '32x32.png',
    '64x64.png',
    '128x128.png',
    '128x128@2x.png',
    'icon.png',
  ]) {
    copyFileSync(join(dir, file), join('src-tauri/icons', file));
  }
  execFileSync('cargo', ['tauri', 'icon', path, '-o', dir, '-p', '1024']);
  copyFileSync(join(dir, '1024x1024.png'), '../../icon.png');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
