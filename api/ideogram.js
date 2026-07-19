// Vercel serverless relay for the Ideogram API.
// Holds no secrets — the browser passes the user's Api-Key through on each request.
// Needed because api.ideogram.ai is not CORS-accessible from a browser, and the
// image URLs it returns are temporary, so the bytes must also be relayed.
//
// Route A: POST /api/ideogram         body { apiKey, endpoint, fields, files } -> Ideogram v3 generate
// Route B: GET  /api/ideogram?url=... -> relays image bytes from an ideogram.ai URL

const ALLOWED_ENDPOINTS = ['generate', 'generate-transparent'];

// Ideogram v3 accepts these as multipart file arrays. It allows 10 MB of
// references, but Vercel caps the whole request body at 4.5 MB, so that is the
// real ceiling — the browser downscales before sending.
const ALLOWED_FILE_FIELDS = ['style_reference_images', 'character_reference_images'];
const MAX_FILES = 3;
const MAX_FILE_BYTES = 3 * 1024 * 1024;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

module.exports = async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'POST') return await relayGenerate(req, res);
    if (req.method === 'GET' && req.query && req.query.url) return await relayImage(req, res);
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
};

async function relayGenerate(req, res) {
  const { apiKey, endpoint, fields, files } = req.body || {};
  if (!apiKey || !fields || typeof fields.prompt !== 'string' || !fields.prompt.trim()) {
    return res.status(400).json({ error: 'apiKey and fields.prompt are required' });
  }
  if (!ALLOWED_ENDPOINTS.includes(endpoint)) {
    return res.status(400).json({ error: 'endpoint must be "generate" or "generate-transparent"' });
  }

  // Ideogram expects multipart/form-data; FormData sets its own boundary header.
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== null && v !== undefined && v !== '') form.append(k, String(v));
  }

  if (files !== undefined) {
    if (!Array.isArray(files)) {
      return res.status(400).json({ error: 'files must be an array' });
    }
    if (files.length > MAX_FILES) {
      return res.status(400).json({ error: 'At most ' + MAX_FILES + ' reference images are allowed' });
    }
    for (const f of files) {
      if (!f || !ALLOWED_FILE_FIELDS.includes(f.field)) {
        return res.status(400).json({ error: 'file.field must be one of ' + ALLOWED_FILE_FIELDS.join(', ') });
      }
      let bytes;
      try {
        bytes = Buffer.from(String(f.data || ''), 'base64');
      } catch {
        return res.status(400).json({ error: 'file.data must be base64' });
      }
      if (!bytes.length) return res.status(400).json({ error: 'A reference image was empty' });
      if (bytes.length > MAX_FILE_BYTES) {
        return res.status(400).json({ error: 'Each reference image must be under 3 MB after downscaling' });
      }
      const type = /^image\/(jpeg|png|webp)$/.test(f.contentType || '') ? f.contentType : 'image/jpeg';
      form.append(f.field, new Blob([bytes], { type }), f.filename || 'reference.jpg');
    }
  }

  const upstream = await fetch('https://api.ideogram.ai/v1/ideogram-v3/' + endpoint, {
    method: 'POST',
    headers: { 'Api-Key': apiKey },
    body: form,
  });

  // Relay status + body verbatim so the client sees real 401/422/429 responses.
  const text = await upstream.text();
  res.status(upstream.status);
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
  return res.send(text);
}

async function relayImage(req, res) {
  let target;
  try {
    target = new URL(req.query.url);
  } catch {
    return res.status(400).json({ error: 'Invalid url parameter' });
  }
  const hostOk = target.hostname === 'ideogram.ai' || target.hostname.endsWith('.ideogram.ai');
  if (target.protocol !== 'https:' || !hostOk) {
    return res.status(400).json({ error: 'Only https ideogram.ai image URLs can be relayed' });
  }

  const upstream = await fetch(target.href);
  if (!upstream.ok) {
    // 403/404 upstream usually means the temporary image URL has expired.
    return res.status(upstream.status).json({ error: 'Upstream image fetch failed — the URL has likely expired' });
  }
  // Vercel function responses cap at ~4.5 MB; Ideogram PNGs are typically 1-3 MB.
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.status(200);
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/png');
  return res.send(buf);
}
