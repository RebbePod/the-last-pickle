export const statusError = (status, message) => Object.assign(new Error(message), { status });

export async function readJson(request, limit = 4096) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw statusError(415, 'Send JSON to this endpoint.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw statusError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Invalid request data. */ }
  throw statusError(400, 'The request body is invalid.');
}

export async function readPhoto(request) {
  const limit = 1_000_000;
  if (request.headers['content-type'] !== 'image/jpeg') {
    throw statusError(415, 'Send a JPEG image to this endpoint.');
  }
  if (Number(request.headers['content-length']) > limit) throw statusError(413, 'The photo is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw statusError(413, 'The photo is too large.');
    chunks.push(chunk);
  }
  const photo = Buffer.concat(chunks);
  if (photo[0] !== 0xff || photo[1] !== 0xd8) throw statusError(400, 'Send a valid JPEG image.');
  return photo;
}

export function respond(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}
