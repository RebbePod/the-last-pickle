import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const modelRoot = resolve(process.env.PANTRY_VISION_MODEL_DIR
  || fileURLToPath(new URL('./models/clip', import.meta.url)));

const groceryLabels = [
  'Apple', 'Apricot', 'Asparagus', 'Avocado', 'Banana', 'Basil', 'Beetroot', 'Bell pepper',
  'Blackberries', 'Blueberries', 'Bok choy', 'Broccoli', 'Brussels sprouts', 'Butternut squash',
  'Cabbage', 'Cantaloupe', 'Carrot', 'Cauliflower', 'Celery', 'Cherries', 'Cilantro', 'Coconut',
  'Corn on the cob', 'Cucumber', 'Date fruit', 'Eggplant', 'Fennel', 'Fig', 'Garlic', 'Ginger',
  'Grapefruit', 'Grapes', 'Green beans', 'Green onion', 'Jalapeño', 'Kale', 'Kiwi', 'Leek', 'Lemon',
  'Lettuce', 'Lime', 'Mango', 'Mushrooms', 'Okra', 'Onion', 'Orange', 'Papaya', 'Parsley', 'Peach',
  'Pear', 'Peas', 'Pineapple', 'Plum', 'Pomegranate', 'Potato', 'Pumpkin', 'Radish', 'Raspberries',
  'Red onion', 'Snap peas', 'Spinach', 'Strawberries', 'Sweet potato', 'Tomato', 'Turnip',
  'Watermelon', 'Zucchini', 'Bread', 'Butter', 'Carton of milk', 'Cheese', 'Chicken breast',
  'Eggs', 'Dried pasta', 'Lentils', 'Peanuts', 'Rice', 'Salmon fillet', 'Tofu', 'Walnuts',
];
const otherLabels = [
  'a bare kitchen counter without any objects', 'an empty table', 'a solid color background',
  'a hand with nothing in it', 'unmarked cardboard packaging',
  'a sheet of paper', 'a bar code on packaging', 'a household object that is not food',
  'several different grocery items together', 'a blurry picture with no recognizable item',
];
const visualDescriptions = {
  Carrot: 'a whole orange carrot with its green leaves',
  'Green onion': 'a bunch of long white and green scallions',
  Parsley: 'a bunch of green parsley leaves',
  Cilantro: 'a bunch of fresh green cilantro leaves',
};
const prompts = [
  ...groceryLabels.map(label => `a photo of ${visualDescriptions[label] || label.toLowerCase()} on a kitchen counter`),
  ...otherLabels.map(label => `a photo of ${label}`),
];
const statusError = (status, message) => Object.assign(new Error(message), { status });

let modelPromise;
let busy = false;

function unitVectors({ data, dims }) {
  const [count, width] = dims;
  return Array.from({ length: count }, (_, i) => {
    const row = data.subarray(i * width, (i + 1) * width);
    const norm = Math.hypot(...row) || 1;
    return Float32Array.from(row, value => value / norm);
  });
}

async function openModel() {
  if (process.env.PANTRY_DISABLE_LOCAL_VISION === '1') {
    throw statusError(503, 'Local photo recognition is turned off.');
  }
  try {
    await access(resolve(modelRoot, 'onnx/vision_model_quantized.onnx'));
    await access(resolve(modelRoot, 'onnx/text_model_quantized.onnx'));
  } catch {
    throw statusError(503, 'The local photo recognition model is not ready.');
  }
  const { AutoProcessor, AutoTokenizer, CLIPVisionModelWithProjection, CLIPTextModelWithProjection, RawImage } =
    await import('@huggingface/transformers');
  const options = {
    dtype: 'q8', local_files_only: true,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  };
  const [processor, tokenizer, vision, text] = await Promise.all([
    AutoProcessor.from_pretrained(modelRoot, options),
    AutoTokenizer.from_pretrained(modelRoot, options),
    CLIPVisionModelWithProjection.from_pretrained(modelRoot, options),
    CLIPTextModelWithProjection.from_pretrained(modelRoot, options),
  ]);
  try {
    const { text_embeds } = await text(tokenizer(prompts, { padding: true, truncation: true }));
    return { processor, vision, RawImage, directions: unitVectors(text_embeds) };
  } finally {
    await text.dispose();
  }
}

export async function recognizePhoto(bytes) {
  if (busy) throw statusError(503, 'The station is already checking a photo. Try again in a moment.');
  busy = true;
  try {
    const { default: sharp } = await import('sharp');
    let pixels;
    try {
      const image = sharp(bytes, { limitInputPixels: 4_000_000 });
      const { channels } = await image.stats();
      if (channels.slice(0, 3).every(channel => channel.stdev < 7)) {
        return { suggestions: [], preferred: '' };
      }
      pixels = await image.rotate()
        .resize(448, 448, { fit: 'contain', background: '#808080' })
        .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
    } catch {
      throw statusError(400, 'The Last Pickle could not open that photo.');
    }
    modelPromise ??= openModel().catch(error => {
      modelPromise = undefined;
      throw error;
    });
    const { processor, vision, RawImage, directions } = await modelPromise;
    const { data, info } = pixels;
    const photo = new RawImage(new Uint8Array(data), info.width, info.height, info.channels);
    const { image_embeds } = await vision(await processor(photo));
    const [vector] = unitVectors(image_embeds);
    const matches = directions.map((direction, i) => ({
      label: groceryLabels[i],
      score: direction.reduce((sum, value, j) => sum + value * vector[j], 0),
    })).sort((a, b) => b.score - a.score);
    const [first, second] = matches;
    if (!first.label || first.score < 0.2) return { suggestions: [], preferred: '' };
    return {
      suggestions: matches.filter(match => match.label && match.score >= first.score - 0.04)
        .slice(0, 3).map(match => match.label),
      preferred: first.score - second.score >= 0.018 ? first.label : '',
    };
  } finally {
    busy = false;
  }
}
