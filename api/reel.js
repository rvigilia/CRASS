// Reel rehearsal (dance.html): turns a public Instagram reel link into a playable video URL.
//
//   GET /api/reel?code=<shortcode>          -> { url } | { error }
//   GET /api/reel?code=<shortcode>&stream=1 -> the video itself, piped (fallback when the
//                                              browser can't play Instagram's CDN URL directly)
//
// No login, no keys. Tries Instagram's embed page first, then its public GraphQL post query.
// shortcut: Instagram changes these endpoints and doc_ids every few months; when links stop
// working, update DOC_IDS from a current downloader (instaloader, yt-dlp) or fall back to file drop.
export const config = { maxDuration: 30 };

const IG = 'https://www.instagram.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const APP_ID = '936619743392459';
const DOC_IDS = ['27128499623469141', '27852811784380813', '8845758582119845'];
const CDN = /^https:\/\/[\w.-]+\.(cdninstagram\.com|fbcdn\.net)\//;

const unesc = s => JSON.parse('"' + s + '"');

function pick(j) {
  const d = j?.data || {};
  const it = d.xdt_api__v1__media__shortcode__web_info?.items?.[0];
  const m = it?.carousel_media?.find(c => c.video_versions) || it;
  return m?.video_versions?.[0]?.url || d.xdt_shortcode_media?.video_url || d.shortcode_media?.video_url || null;
}

async function fromEmbed(code) {
  const r = await fetch(`${IG}/p/${code}/embed/captioned/`, { headers: { 'user-agent': UA, accept: 'text/html' } });
  const html = await r.text();
  const m = html.match(/\\?"video_url\\?":\\?"(https:[^"]+?)\\?"/);
  if (!m) return null;
  let s = m[1];
  // the embed nests JSON inside a JS string, so it can be escaped twice
  for (let i = 0; i < 2 && s.includes('\\'); i++) s = unesc(s);
  return s;
}

async function fromGraphql(code) {
  const home = await fetch(`${IG}/`, { headers: { 'user-agent': UA, accept: 'text/html' } });
  const cookies = (home.headers.getSetCookie?.() || []).map(c => c.split(';')[0]);
  const csrf = (cookies.find(c => c.startsWith('csrftoken=')) || '').slice(10);
  const html = await home.text();
  const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"/)?.[1] || '';
  for (const doc_id of DOC_IDS) {
    const body = new URLSearchParams({
      lsd, doc_id, fb_api_caller_class: 'RelayModern', server_timestamps: 'true',
      variables: JSON.stringify({
        shortcode: code,
        __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false,
        __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: false,
        __relay_internal__pv__PolarisAIGMMediaWebLabelEnabledrelayprovider: false,
      }),
    });
    const r = await fetch(`${IG}/graphql/query`, {
      method: 'POST', body,
      headers: {
        'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded', accept: '*/*',
        'x-ig-app-id': APP_ID, 'x-csrftoken': csrf, 'x-fb-lsd': lsd, 'x-asbd-id': '129477',
        origin: IG, referer: `${IG}/reel/${code}/`, cookie: cookies.join('; '),
      },
    }).catch(() => null);
    if (!r?.ok) continue;
    const url = pick(await r.json().catch(() => null));
    if (url) return url;
  }
  return null;
}

export default async function handler(req, res) {
  const code = String(req.query.code || '');
  if (!/^[\w-]{5,40}$/.test(code)) return res.status(400).json({ error: 'bad link' });
  let url = null;
  for (const f of [fromEmbed, fromGraphql]) {
    try { url = await f(code); } catch {}
    if (url && CDN.test(url)) break;
    url = null;
  }
  if (!url) return res.status(404).json({ error: 'Instagram did not hand over this video. It may be private, or Instagram changed its site.' });

  if (!req.query.stream) {
    res.setHeader('cache-control', 'no-store');
    return res.status(200).json({ url });
  }
  const up = await fetch(url, { headers: { 'user-agent': UA, ...(req.headers.range ? { range: req.headers.range } : {}) } });
  res.status(up.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const v = up.headers.get(h); if (v) res.setHeader(h, v);
  }
  const reader = up.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(value); }
  res.end();
}
