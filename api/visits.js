// v0.76: visits to the maintenance note (ryan). The page counts itself once per browser per
// day, never on a device the owner has signed in on (client side, see AuthGate).
//
//   POST /api/visits { action: 'hit' }                      -> { ok }
//   POST /api/visits { action: 'hit', id, ref, ret, lang, tz } -> { ok }
//   POST /api/visits { action: 'end', id, ms, admin }          -> { ok }   (sendBeacon, text body)
//   POST /api/visits { action: 'read', acct, authToken }       -> { total, recent: [...] }  (owner only)
//
// Stored: a total and the last 200 visits (time, Vercel's country / region / city guess, device
// type, system, browser, referring site, new or returning, language, time zone; no IP), plus
// each visit's time on the note and Admin login click for 90 days.
// shortcut: anyone can post 'hit' and inflate the count; add a per-IP daily limit if that matters.
import { cors, readBody, kv, checkCaller, storeDown } from './_ash.js';

// v0.77: what kind of device, from the browser's user-agent. A laptop and a desktop look the
// same ("Computer"), and iPads on iPadOS 13+ say they are Macs, so they count as computers.
export function device(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const kind = /bot|crawl|spider|preview|headless/i.test(ua) ? 'Bot'
    : /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'Tablet'
    : /Mobi|iPhone/.test(ua) ? 'Phone' : ua ? 'Computer' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return { kind, os, br };
}

const TOTAL = 'crass:visits:total';
const LOG = 'crass:visits:log';
const END = 'crass:visits:end:';
const ID = /^[a-z0-9]{8,24}$/;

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
      const s = (x, n) => String(x || '').slice(0, n);
      const entry = JSON.stringify({ t: Date.now(), c: s(req.headers['x-vercel-ip-country'], 2), city,
        region: s(req.headers['x-vercel-ip-country-region'], 8), ...device(s(req.headers['user-agent'], 400)),
        id: ID.test(body.id || '') ? body.id : '', ref: s(body.ref, 80), ret: !!body.ret, lang: s(body.lang, 20), tz: s(body.tz, 40) });
      await redis(['INCR', TOTAL]);
      await redis(['LPUSH', LOG, entry]);
      await redis(['LTRIM', LOG, '0', '199']);
      return res.status(200).json({ ok: true });
    }
    if (body.action === 'end') {   // time on the note + whether they clicked Admin login
      if (!ID.test(body.id || '')) return res.status(400).json({ error: 'id' });
      const ms = Math.max(0, Math.min(Number(body.ms) || 0, 864e5));
      await redis(['SET', `${END}${body.id}`, JSON.stringify({ ms, admin: !!body.admin }), 'EX', '7776000']);   // 90 days
      return res.status(200).json({ ok: true });
    }
    if (body.action === 'read') {
      const no = await checkCaller(redis, body);
      if (no) return res.status(no[0]).json(no[1]);
      const total = Number(await redis(['GET', TOTAL])) || 0;
      const log = (await redis(['LRANGE', LOG, '0', '49'])) || [];
      const recent = log.map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
      const ids = recent.filter((x) => x.id);
      if (ids.length) {
        const ends = (await redis(['MGET', ...ids.map((x) => `${END}${x.id}`)])) || [];
        ids.forEach((x, i) => { try { Object.assign(x, JSON.parse(ends[i]) || {}); } catch { /* none yet */ } });
      }
      return res.status(200).json({ total, recent });
    }
    return res.status(400).json({ error: 'action' });
  } catch (e) {
    if (e && e.kv) return storeDown(res);
    return res.status(500).json({ error: 'server' });
  }
}
