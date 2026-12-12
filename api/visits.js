// v0.76: visits to the maintenance note (ryan). The page counts itself once per browser per
// day, never on a device the owner has signed in on (client side, see AuthGate).
//
//   POST /api/visits { action: 'hit' }                      -> { ok }
//   POST /api/visits { action: 'read', acct, authToken }    -> { total, recent: [{ t, c, city }] }  (owner only)
//
// Stored: a total and the last 200 visits (time, and Vercel's country / city guess; no IP).
// shortcut: anyone can post 'hit' and inflate the count; add a per-IP daily limit if that matters.
import { cors, readBody, kv, checkCaller, storeDown } from './_ash.js';

const TOTAL = 'crass:visits:total';
const LOG = 'crass:visits:log';

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const redis = kv();
  if (!redis) return storeDown(res);
  let body;
  try { body = readBody(req); } catch { return res.status(400).json({ error: 'bad_json' }); }
  try {
    if (body.action === 'hit') {
      let city = '';
      try { city = decodeURIComponent(String(req.headers['x-vercel-ip-city'] || '')).slice(0, 40); } catch { /* odd header */ }
      const entry = JSON.stringify({ t: Date.now(), c: String(req.headers['x-vercel-ip-country'] || '').slice(0, 2), city });
      await redis(['INCR', TOTAL]);
      await redis(['LPUSH', LOG, entry]);
      await redis(['LTRIM', LOG, '0', '199']);
      return res.status(200).json({ ok: true });
    }
    if (body.action === 'read') {
      const no = await checkCaller(redis, body);
      if (no) return res.status(no[0]).json(no[1]);
      const total = Number(await redis(['GET', TOTAL])) || 0;
      const log = (await redis(['LRANGE', LOG, '0', '49'])) || [];
      const recent = log.map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
      return res.status(200).json({ total, recent });
    }
    return res.status(400).json({ error: 'action' });
  } catch (e) {
    if (e && e.kv) return storeDown(res);
    return res.status(500).json({ error: 'server' });
  }
}
