import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  renameSync,
  rmSync,
  lstatSync,
  readdirSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const source = {
  tinyasr:
    'TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/',
  sortformer:
    'ardaminsin/diar_streaming_sortformer_4spk-v2.1-onnx/resolve/a274d1d4033c58f9ba508a4189ecc79995a8d55d/',
};
const files = [
  [
    'tinyasr',
    'tr-az.tzf.gz',
    '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78',
  ],
  [
    'tinyasr',
    'silero_vad.onnx.gz',
    '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  ],
  [
    'sortformer',
    'mel.onnx',
    'a0c233da80fcc5b7ca8b10f852f9809754e1f97d96e23fe75448adddf0980b14',
  ],
  [
    'sortformer',
    'step.onnx',
    'e7240ce92b02cbd48063b7c15145cc1a44c7c7310b09950d303dba4245276d69',
  ],
];
async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
const verifyOnly = process.argv[2] === '--verify';
const root = verifyOnly
  ? process.argv[3]
  : fileURLToPath(new URL('../src-tauri/resources/', import.meta.url));
const notices = [
  'tinyasr/LICENSE',
  'tinyasr/NOTICE.txt',
  'tinyasr/SILERO-LICENSE.txt',
  'sortformer/LICENSE',
  'sortformer/NOTICE',
];
const assetPath = (group, name) =>
  join(group, group === 'sortformer' ? 'sortformer-' + name : name);
// Tauri copies entire resource folders, including local files ignored by Git.
const allowed = new Set([
  ...notices.map(name => join(...name.split('/'))),
  ...files.map(([group, name]) => assetPath(group, name)),
]);
for (const group of Object.keys(source)) {
  const dir = join(root, group);
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid model directory');
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isFile() || !allowed.has(join(group, item.name)))
      throw Error('Unexpected file in ' + group + ' resources. Check before packaging.');
  }
}
for (const notice of notices) {
  if (!lstatSync(join(root, notice)).size)
    throw Error('Missing notice: ' + notice);
}
for (const [group, name, hash] of files) {
  const path = join(root, assetPath(group, name));
  if (existsSync(path) && (await sha256(path)) === hash) continue;
  if (verifyOnly) throw Error('Missing or invalid packaged model: ' + path);
  const temp = path + '.part-' + process.pid;
  try {
    console.log('Preparing', group, name);
    const url = 'https://huggingface.co/' + source[group] + name;
    execFileSync(
      'curl',
      ['-fsSL', '--retry', '3', '--max-time', '1200', url, '-o', temp],
      { stdio: 'inherit' },
    );
    if ((await sha256(temp)) !== hash)
      throw Error('Invalid checksum for ' + name);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
console.log('Verified TinyASR, internal VAD and Sortformer');
