import { appUrl } from './paths.js';

const barcodePattern = /^\d{8,14}$/;

let readerPromise;
async function getReader() {
  readerPromise ??= Promise.all([import('@zxing/browser'), import('@zxing/library')]).then(([browser, library]) => {
    const formats = [library.BarcodeFormat.EAN_8, library.BarcodeFormat.EAN_13, library.BarcodeFormat.UPC_A,
      library.BarcodeFormat.UPC_E, library.BarcodeFormat.ITF, library.BarcodeFormat.CODE_128];
    return new browser.BrowserMultiFormatReader(new Map([[library.DecodeHintType.POSSIBLE_FORMATS, formats]]));
  }).catch(error => {
    readerPromise = undefined;
    throw error;
  });
  return readerPromise;
}

export async function readBarcode(canvas, tryRotation = false) {
  const code = await decodeBarcode(canvas);
  if (code || !tryRotation) return code;
  const rotated = document.createElement('canvas');
  rotated.width = canvas.height;
  rotated.height = canvas.width;
  const context = rotated.getContext('2d');
  context.translate(rotated.width, 0);
  context.rotate(Math.PI / 2);
  context.drawImage(canvas, 0, 0);
  return decodeBarcode(rotated);
}

async function decodeBarcode(canvas) {
  const reader = await getReader();
  try {
    const result = reader.decodeFromCanvas(canvas);
    const code = result.getText().trim();
    return barcodePattern.test(code) ? code : null;
  } catch (error) {
    if (['NotFoundException', 'ChecksumException', 'FormatException'].includes(error.name || error.constructor.name)
      || ['NotFoundException', 'ChecksumException', 'FormatException'].includes(error.getKind?.())) return null;
    throw error;
  }
}

let ocrPromise;
export async function readLabel(canvas) {
  ocrPromise ??= import('tesseract.js').then(({ createWorker }) => createWorker('eng', 1, {
    workerPath: appUrl('ocr/worker.min.js'),
    corePath: appUrl('ocr'),
    langPath: appUrl('ocr'),
  })).catch(error => {
    ocrPromise = undefined;
    throw error;
  });
  const worker = await ocrPromise;
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
  const lines = (data.blocks || []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
    .map(line => ({
      text: line.text.trim().replace(/\s+/gu, ' '),
      confidence: line.confidence,
      height: line.bbox.y1 - line.bbox.y0,
    }))
    .sort((first, second) => second.height - first.height);
  return { text: data.text, lines };
}

export function jpegFrame(canvas, limit = 1000) {
  const scale = Math.min(1, limit / Math.max(canvas.width, canvas.height));
  const image = document.createElement('canvas');
  image.width = Math.max(1, Math.round(canvas.width * scale));
  image.height = Math.max(1, Math.round(canvas.height * scale));
  const context = image.getContext('2d', { alpha: false });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, image.width, image.height);
  context.drawImage(canvas, 0, 0, image.width, image.height);
  return new Promise(resolve => image.toBlob(resolve, 'image/jpeg', 0.85));
}

export function drawFrame(video, target, canvas, limit) {
  const videoBox = video.getBoundingClientRect();
  const targetBox = target.getBoundingClientRect();
  const scale = Math.max(videoBox.width / video.videoWidth, videoBox.height / video.videoHeight);
  const offsetX = (video.videoWidth * scale - videoBox.width) / 2;
  const offsetY = (video.videoHeight * scale - videoBox.height) / 2;
  const x = (targetBox.left - videoBox.left + offsetX) / scale;
  const y = (targetBox.top - videoBox.top + offsetY) / scale;
  const width = targetBox.width / scale;
  const height = targetBox.height / scale;
  const downscale = Math.min(1, limit / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * downscale));
  canvas.height = Math.max(1, Math.round(height * downscale));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function drawPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const photo = new Image();
    photo.src = url;
    await photo.decode();
    const scale = Math.min(1, 1600 / Math.max(photo.naturalWidth, photo.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(photo, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function spokenName(transcript) {
  return transcript
    .trim()
    .replace(/^\s*(?:hey[, ]+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:i\s+(?:need|want)|we\s+need|add|put)\s+/i, '')
    .replace(/\s+(?:(?:on|to)\s+(?:my|our|the)\s+(?:shopping\s+)?list|please)[.!?]*$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
}
