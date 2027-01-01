import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  renameSync,
  mkdirSync,
  rmSync,
  lstatSync,
  readdirSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const source = {
  memory:
    'Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/',
  wespeaker:
    'Wespeaker/wespeaker-voxceleb-resnet34/resolve/ff1ac5bca8ef11e90662b879aa923979e0bd277b/',
  tinyasr:
    'TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/',
  nemotron:
    'FluidInference/nemotron-3-diarization-coreml/resolve/25a90f97f254428d4b30374b76af9c74fdee8327/',
};
const files = [
  [
    'memory',
    'model_quantized.onnx',
    '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
  ],
  [
    'memory',
    'tokenizer.json',
    'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441',
  ],
  [
    'wespeaker',
    'voxceleb_resnet34.onnx',
    '9fea6516d7ad6bf0a76c7689f5a49b65d330fad6dde96c91bb4435ffbfe056a1',
  ],
  [
    'tinyasr',
    'en-ru-uk.tzf.gz',
    '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
  ],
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
    'nemotron',
    'learnable_sil_emb.bin',
    'd4417b3c0eabdf7c47032fac2b5b5a7ee83d819a6ddda8fd8eaf74e2b5cc4ac7',
  ],
  [
    'nemotron',
    'fast32.mlmodelc/analytics/coremldata.bin',
    '7932ba85d07f09ba8feff996e1278f376a9139e31141d2827021f1c225e590ae',
  ],
  [
    'nemotron',
    'fast32.mlmodelc/coremldata.bin',
    'fbc2d4dc25147427269e4774a5b8e3dd6b613e8c8458d74c7462a1a377dbae75',
  ],
  [
    'nemotron',
    'fast32.mlmodelc/model.mil',
    'e2f0cbbf88e824385475779b637c36281c5f98f339783840bdf7b3dfcd08c123',
  ],
  [
    'nemotron',
    'fast32.mlmodelc/weights/weight.bin',
    '7353d8e7a5d29a8d15edf86dbf40bed4e82b7b8f456f302d5cdcbf850ed25358',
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
  'memory/LICENSE',
  'memory/NOTICE',
  'wespeaker/LICENSE',
  'wespeaker/NOTICE',
  'tinyasr/LICENSE',
  'tinyasr/NOTICE.txt',
  'tinyasr/SILERO-LICENSE.txt',
  'nemotron/LICENSE',
  'nemotron/NOTICE',
  'nemotron/FluidAudio-LICENSE',
];
const assetPath = (group, name) => join(group, name);
// Tauri copies entire resource folders, including local files ignored by Git.
const allowed = new Set([
  ...notices.map((name) => join(...name.split('/'))),
  ...files.map(([group, name]) => assetPath(group, name)),
]);
function checkDirectory(group) {
  const dir = join(root, group);
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid model directory');
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const relative = join(group, item.name);
    if (item.isDirectory() && [...allowed].some(file => file.startsWith(relative + '/'))) {
      checkDirectory(relative);
    } else if (!item.isFile() || !allowed.has(relative)) {
      throw Error('Unexpected model resource: ' + relative);
    }
  }
}
for (const group of Object.keys(source)) checkDirectory(group);
for (const notice of notices) {
  if (!lstatSync(join(root, notice)).size)
    throw Error('Missing notice: ' + notice);
}
for (const [group, name, hash] of files) {
  const path = join(root, assetPath(group, name));
  if (existsSync(path) && (await sha256(path)) === hash) continue;
  if (verifyOnly) throw Error('Missing or invalid packaged model: ' + path);
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + '.part-' + process.pid;
  try {
    console.log('Preparing', group, name);
    const url =
      'https://huggingface.co/' +
      source[group] +
      (group === 'memory' && name.endsWith('.onnx') ? 'onnx/' : '') +
      name.replace('fast32.mlmodelc/', 'monolithic/v2/Nemotron3Diarizer_fast32.mlmodelc/');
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
console.log('Verified TinyASR, internal VAD, Nemotron 3, WeSpeaker and MiniLM');
