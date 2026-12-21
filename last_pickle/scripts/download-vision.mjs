import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { modelRoot } from '../vision.mjs';

const revision = '6b7c523703ae26e39be4b03774966f8571c7f523';
const files = [
  ['config.json', 4524],
  ['preprocessor_config.json', 520],
  ['tokenizer.json', 2224119],
  ['tokenizer_config.json', 775],
  ['onnx/text_model_quantized.onnx', 64504507, '73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a'],
  ['onnx/vision_model_quantized.onnx', 89117001, '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299'],
];

async function matches(file, size, digest) {
  if ((await stat(file).catch(() => null))?.size !== size) return false;
  if (!digest) return true;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === digest;
}

await Promise.all(files.map(async ([filename, size, digest]) => {
  const output = join(modelRoot, filename);
  if (await matches(output, size, digest)) return;
  await mkdir(dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.download`;
  try {
    const result = await fetch(`https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/${revision}/${filename}?download=true`, {
      signal: AbortSignal.timeout(150000),
    });
    if (!result.ok || !result.body) throw new Error(`${filename}: HTTP ${result.status}`);
    await pipeline(Readable.fromWeb(result.body), createWriteStream(temporary, { mode: 0o600 }));
    if (!(await matches(temporary, size, digest))) throw new Error(`${filename}: downloaded file failed verification`);
    await rename(temporary, output);
    console.log(`Installed ${filename}`);
  } finally {
    await rm(temporary, { force: true });
  }
}));
