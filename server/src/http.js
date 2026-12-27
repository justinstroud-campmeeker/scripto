// Small helpers for JSON responses and request bodies.

export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export const errorResponse = (err) => json({ error: err.message }, err.status, err.headers);

/** Parse a JSON body of at most `maxBytes`. */
export async function readJson(request, maxBytes = 64 * 1024) {
  const length = Number(request.headers.get('Content-Length'));
  if (length > maxBytes) throw new HttpError(413, 'That request is too large.');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'That request is too large.');
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'The request body must be a JSON object.');
  }
}

/** Every API response carries the server's clock, so clients can correct their own (commit times). */
export function withServerTime(response) {
  const out = new Response(response.body, response);
  out.headers.set('X-Server-Time', String(Date.now()));
  return out;
}
