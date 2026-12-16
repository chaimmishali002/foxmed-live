// Builds tomix/data.enc.json from the Windsor.ai API.
// Env: WINDSOR_API_KEY, DASH_PASSWORD. Node 20+.
import { readFile, writeFile } from 'node:fs/promises';
import { webcrypto as crypto } from 'node:crypto';

const KEY = process.env.WINDSOR_API_KEY;
const PW = process.env.DASH_PASSWORD;
if (!KEY || !PW) { console.error('Missing WINDSOR_API_KEY or DASH_PASSWORD'); process.exit(1); }

const OUT = new URL('../tomix/data.enc.json', import.meta.url);
const ACC = {
  main: { type: 'meta', id: '209025820705157' },
  tox: { type: 'meta', id: '2935883526783850' },
  google: { type: 'google', id: '512-540-2156' },
};
const PER = ['today', 'yesterday', 'last_7d', 'last_30d', 'this_month', 'last_month'];

// Dates in Israel time. Returns {preset} or {from,to} for the Windsor query, plus the displayed range.
const ilDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
const addDays = (s, k) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
function range(per) {
  const t = ilDate(), y = addDays(t, -1), m1 = t.slice(0, 8) + '01';
  switch (per) {
    case 'today': return { from: t, to: t };
    case 'yesterday': return { from: y, to: y };
    case 'last_7d': return { from: addDays(t, -7), to: y };
    case 'last_30d': return { from: addDays(t, -30), to: y };
    case 'this_month': return { from: m1, to: t };
    case 'last_month': { const e = addDays(m1, -1); return { from: e.slice(0, 8) + '01', to: e }; }
  }
}
const ITER = 250000;

const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = v => Math.round(n(v) * 100) / 100;
const clean = s => String(s || '').replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function windsor(connector, account, fields, when) {
  const u = new URL(`https://connectors.windsor.ai/${connector}`);
  u.searchParams.set('api_key', KEY);
  u.searchParams.set('fields', fields.join(','));
  if (typeof when === 'string') u.searchParams.set('date_preset', when);
  else { u.searchParams.set('date_from', when.from); u.searchParams.set('date_to', when.to); }
  const datePreset = typeof when === 'string' ? when : `${when.from}..${when.to}`;
  u.searchParams.set('select_accounts', account);
  let last;
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(180000) });
      const txt = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
      const j = JSON.parse(txt);
      const rows = Array.isArray(j) ? j : j.data;
      if (!Array.isArray(rows)) throw new Error('Unexpected response: ' + txt.slice(0, 200));
      return rows;
    } catch (e) {
      last = e;
      console.warn(`retry ${i + 1} ${connector} ${datePreset} [${fields.slice(0, 3)}]: ${e.message}`);
      await sleep(5000 * (i + 1));
    }
  }
  throw last;
}

async function buildMeta(id, per) {
  const camps = (await windsor('facebook', id, ['campaign', 'campaign_effective_status', 'campaign_objective', 'spend', 'impressions', 'reach', 'link_clicks', 'ctr', 'actions_purchase', 'action_values_purchase', 'actions_add_to_cart', 'action_values_add_to_cart'], per)).filter(r => n(r.spend) > 0);
  let sets = [];
  try {
    sets = (await windsor('facebook', id, ['campaign', 'adset_name', 'spend', 'actions_purchase', 'action_values_purchase'], per)).filter(r => n(r.spend) > 0);
  } catch (e) { console.warn('adsets skipped:', e.message); }
  const plat = await windsor('facebook', id, ['publisher_platform', 'spend', 'actions_purchase', 'action_values_purchase'], per);
  const tot = await windsor('facebook', id, ['account_name', 'spend', 'impressions', 'reach'], per);
  return {
    camps: camps.map(r => ({ n: clean(r.campaign), st: r.campaign_effective_status || '', obj: r.campaign_objective || '', sp: r2(r.spend), imp: n(r.impressions), reach: n(r.reach), clk: n(r.link_clicks), ctr: n(r.ctr), pur: n(r.actions_purchase), rev: r2(r.action_values_purchase), atc: n(r.actions_add_to_cart), atcv: r2(r.action_values_add_to_cart) })),
    sets: sets.map(r => ({ c: clean(r.campaign), n: clean(r.adset_name), sp: r2(r.spend), pur: n(r.actions_purchase), rev: r2(r.action_values_purchase) })),
    plat: plat.filter(r => n(r.spend) > 0).map(r => ({ p: r.publisher_platform || 'unknown', sp: r2(r.spend), pur: n(r.actions_purchase), rev: r2(r.action_values_purchase) })),
    tot: { reach: n(tot[0]?.reach), imp: n(tot[0]?.impressions) },
  };
}

async function buildGoogle(id, per) {
  const camps = (await windsor('google_ads', id, ['campaign', 'campaign_status', 'campaign_type', 'cost', 'impressions', 'clicks', 'ctr', 'conversions', 'conversions_value'], per)).filter(r => n(r.cost) > 0);
  let sets = [];
  try {
    sets = (await windsor('google_ads', id, ['campaign', 'ad_group_name', 'cost', 'conversions', 'conversions_value'], per)).filter(r => n(r.cost) > 0);
  } catch (e) { console.warn('ad groups skipped:', e.message); }
  return {
    camps: camps.map(r => ({ n: clean(r.campaign), st: r.campaign_status || '', obj: r.campaign_type || '', sp: r2(r.cost), imp: n(r.impressions), clk: n(r.clicks), ctr: n(r.ctr), pur: r2(r.conversions), rev: r2(r.conversions_value) })),
    sets: sets.map(r => ({ c: clean(r.campaign), n: clean(r.ad_group_name), sp: r2(r.cost), pur: r2(r.conversions), rev: r2(r.conversions_value) })),
    plat: [], tot: {},
  };
}

// Meta: campaign daily budget is in agorot; lifetime budget in shekels. Ad set budgets in agorot.
async function metaBudgets(id) {
  const c = await windsor('facebook', id, ['campaign', 'campaign_daily_budget', 'campaign_lifetime_budget', 'campaign_stop_time', 'spend'], 'this_month');
  let a = [];
  try { a = await windsor('facebook', id, ['campaign', 'adset_name', 'adset_daily_budget', 'adset_lifetime_budget'], 'last_3d'); } catch (e) { console.warn('adset budgets skipped:', e.message); }
  const out = [];
  for (const r of c) {
    if (n(r.spend) <= 0) continue;
    const name = clean(r.campaign);
    const end = r.campaign_stop_time ? String(r.campaign_stop_time).slice(0, 10) : undefined;
    const b = { n: name };
    if (end) b.end = end;
    if (n(r.campaign_daily_budget) > 0) Object.assign(b, { t: 'd', v: n(r.campaign_daily_budget) / 100, lvl: 'c' });
    else if (n(r.campaign_lifetime_budget) > 0) Object.assign(b, { t: 'l', v: n(r.campaign_lifetime_budget), lvl: 'c' });
    else {
      const sets = {}; let d = 0, l = 0;
      for (const x of a) if (clean(x.campaign) === name) {
        if (n(x.adset_daily_budget) > 0) { sets[clean(x.adset_name)] = n(x.adset_daily_budget) / 100; d += n(x.adset_daily_budget) / 100; }
        else if (n(x.adset_lifetime_budget) > 0) { l += n(x.adset_lifetime_budget) / 100; }
      }
      if (d > 0) Object.assign(b, { t: 'd', v: d, lvl: 'a', sets });
      else if (l > 0) Object.assign(b, { t: 'l', v: l, lvl: 'a' });
    }
    out.push(b);
  }
  return out;
}

async function googleBudgets(id) {
  const rows = await windsor('google_ads', id, ['campaign', 'budget_amount'], 'last_1d');
  return rows.filter(r => n(r.budget_amount) >= 1).map(r => ({ n: clean(r.campaign), t: 'd', v: n(r.budget_amount), lvl: 'c' }));
}

// Active ads with spend in the last 7 days (incl. today), with preview links.
async function metaAds(id) {
  let rows;
  try { rows = await windsor('facebook', id, ['campaign', 'adset_name', 'ad_name', 'ad_id', 'effective_status', 'ad_preview_shareable_link', 'thumbnail_url', 'spend', 'actions_purchase'], 'last_7dT'); }
  catch (e) { console.warn('effective_status not available, retrying without it:', e.message); rows = await windsor('facebook', id, ['campaign', 'adset_name', 'ad_name', 'ad_id', 'ad_preview_shareable_link', 'thumbnail_url', 'spend', 'actions_purchase'], 'last_7dT'); }
  const m = new Map();
  for (const r of rows) {
    if (!r.ad_id || n(r.spend) <= 0) continue;
    if (r.effective_status && r.effective_status !== 'ACTIVE') continue;
    const a = m.get(r.ad_id) || { c: clean(r.campaign), s: clean(r.adset_name), n: clean(r.ad_name), pv: r.ad_preview_shareable_link || '', th: r.thumbnail_url || '', sp: 0, pur: 0 };
    a.sp = r2(a.sp + n(r.spend)); a.pur += n(r.actions_purchase);
    m.set(r.ad_id, a);
  }
  return [...m.values()].sort((a, b) => b.sp - a.sp);
}
const firstUrl = v => { try { const a = JSON.parse(v); return Array.isArray(a) ? a[0] || '' : String(v || ''); } catch { return String(v || '').replace(/^\["?|"?\]$/g, ''); } };
const stripUtm = u => { try { const x = new URL(u); [...x.searchParams.keys()].forEach(k => { if (/^(utm_|gclid|eventbuzz)/.test(k)) x.searchParams.delete(k); }); return x.toString(); } catch { return u; } };
async function googleAds(id) {
  const base = ['campaign', 'ad_group_name', 'ad_id', 'ad_group_ad_status', 'ad_type', 'ad_final_urls', 'cost', 'conversions'];
  const m = new Map();
  const add = (r, extra) => {
    if (!r.ad_id || n(r.cost) <= 0 || r.ad_group_ad_status !== 'ENABLED') return;
    const a = m.get(r.ad_id) || { c: clean(r.campaign), s: clean(r.ad_group_name), n: '', k: /SEARCH/.test(r.ad_type || '') ? 'search' : (/VIDEO/.test(r.ad_type || '') ? 'video' : 'other'), url: stripUtm(firstUrl(r.ad_final_urls)), sp: r2(r.cost), pur: r2(r.conversions) };
    Object.assign(a, extra(r));
    m.set(r.ad_id, a);
  };
  try {
    for (const r of await windsor('google_ads', id, [...base, 'ad_responsive_search_ad_headlines'], 'last_7dT')) add(r, r => {
      let h = []; try { h = JSON.parse(r.ad_responsive_search_ad_headlines || '[]').map(x => x.text).filter(Boolean); } catch {}
      return h.length ? { n: h[0], h: h.slice(1, 4).join(' | ') } : {};
    });
  } catch (e) { console.warn('google search ads skipped:', e.message); }
  try {
    for (const r of await windsor('google_ads', id, [...base, 'video_id', 'image_url'], 'last_7dT')) add(r, r => {
      const o = {};
      if (r.video_id) { o.yt = r.video_id; o.th = `https://i.ytimg.com/vi/${r.video_id}/hqdefault.jpg`; o.n = o.n || 'סרטון יוטיוב'; }
      else if (r.image_url) o.th = r.image_url;
      return o;
    });
  } catch (e) { console.warn('google video/image ads skipped:', e.message); }
  for (const a of m.values()) if (!a.n) a.n = a.k === 'search' ? 'מודעת חיפוש' : 'מודעה';
  return [...m.values()].sort((a, b) => b.sp - a.sp);
}

// Daily rows for the last 90 days (for custom ranges), in compact index form.
const DAYS = 90;
function chunks() {
  const t = ilDate(), out = [];
  let from = addDays(t, -DAYS + 1);
  while (from <= t) { const to = addDays(from, 29) < t ? addDays(from, 29) : t; out.push({ from, to }); from = addDays(to, 1); }
  return out;
}
function indexer() { const a = [], m = new Map(); return { a, i: v => { if (!m.has(v)) { m.set(v, a.length); a.push(v); } return m.get(v); } }; }
const day = r => String(r.date || '').slice(0, 10);
async function rowsByChunk(connector, id, fields) {
  const out = [];
  for (const ch of chunks()) out.push(...await windsor(connector, id, fields, ch));
  return out.sort((a, b) => day(a) < day(b) ? -1 : 1);
}
async function dailyMeta(id) {
  const D = indexer(), C = indexer(), S = indexer(), P = indexer(), st = [], ob = [];
  const cm = [], sm = [], pm = [];
  for (const r of await rowsByChunk('facebook', id, ['date', 'campaign', 'campaign_effective_status', 'campaign_objective', 'spend', 'impressions', 'link_clicks', 'actions_purchase', 'action_values_purchase', 'actions_add_to_cart', 'action_values_add_to_cart'])) {
    if (n(r.spend) <= 0) continue;
    const ci = C.i(clean(r.campaign)); st[ci] = r.campaign_effective_status || st[ci] || ''; ob[ci] = r.campaign_objective || ob[ci] || '';
    cm.push([D.i(day(r)), ci, r2(r.spend), n(r.impressions), n(r.link_clicks), n(r.actions_purchase), r2(r.action_values_purchase), n(r.actions_add_to_cart), r2(r.action_values_add_to_cart)]);
  }
  try {
    for (const r of await rowsByChunk('facebook', id, ['date', 'campaign', 'adset_name', 'spend', 'actions_purchase', 'action_values_purchase'])) {
      if (n(r.spend) <= 0) continue;
      sm.push([D.i(day(r)), C.i(clean(r.campaign)), S.i(clean(r.adset_name)), r2(r.spend), n(r.actions_purchase), r2(r.action_values_purchase)]);
    }
  } catch (e) { console.warn('daily adsets skipped:', e.message); }
  for (const r of await rowsByChunk('facebook', id, ['date', 'publisher_platform', 'spend', 'actions_purchase', 'action_values_purchase'])) {
    if (n(r.spend) <= 0) continue;
    pm.push([D.i(day(r)), P.i(r.publisher_platform || 'unknown'), r2(r.spend), n(r.actions_purchase), r2(r.action_values_purchase)]);
  }
  return finishDaily(D, C, S, P, st, ob, cm, sm, pm);
}
async function dailyGoogle(id) {
  const D = indexer(), C = indexer(), S = indexer(), P = indexer(), st = [], ob = [];
  const cm = [], sm = [];
  for (const r of await rowsByChunk('google_ads', id, ['date', 'campaign', 'campaign_status', 'campaign_type', 'cost', 'impressions', 'clicks', 'conversions', 'conversions_value'])) {
    if (n(r.cost) <= 0) continue;
    const ci = C.i(clean(r.campaign)); st[ci] = r.campaign_status || st[ci] || ''; ob[ci] = r.campaign_type || ob[ci] || '';
    cm.push([D.i(day(r)), ci, r2(r.cost), n(r.impressions), n(r.clicks), r2(r.conversions), r2(r.conversions_value)]);
  }
  try {
    for (const r of await rowsByChunk('google_ads', id, ['date', 'campaign', 'ad_group_name', 'cost', 'conversions', 'conversions_value'])) {
      if (n(r.cost) <= 0) continue;
      sm.push([D.i(day(r)), C.i(clean(r.campaign)), S.i(clean(r.ad_group_name)), r2(r.cost), r2(r.conversions), r2(r.conversions_value)]);
    }
  } catch (e) { console.warn('daily ad groups skipped:', e.message); }
  return finishDaily(D, C, S, P, st, ob, cm, sm, []);
}
// Re-map day indexes so the day list is sorted (rows refer to positions in d).
function finishDaily(D, C, S, P, st, ob, cm, sm, pm) {
  const order = D.a.map((v, i) => [v, i]).sort((a, b) => a[0] < b[0] ? -1 : 1);
  const remap = new Map(order.map(([, old], neu) => [old, neu]));
  const fix = rows => rows.map(r => [remap.get(r[0]), ...r.slice(1)]);
  return { d: order.map(x => x[0]), c: C.a, st, ob, s: S.a, p: P.a, cm: fix(cm), sm: fix(sm), pm: fix(pm) };
}

const b64 = u8 => Buffer.from(u8).toString('base64');
async function deriveKey(salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(PW), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(salt);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}
async function decryptPrev() {
  try {
    const f = JSON.parse(await readFile(OUT, 'utf8'));
    const key = await deriveKey(Buffer.from(f.salt, 'base64'));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(f.iv, 'base64') }, key, Buffer.from(f.ct, 'base64'));
    return JSON.parse(new TextDecoder().decode(pt)).snaps || {};
  } catch { return {}; }
}

const prev = await decryptPrev();
const snaps = {};
let fails = 0;
await Promise.all(Object.entries(ACC).map(async ([acc, A]) => {
  for (const per of PER) {
    const key = `${acc}_${per}`;
    const rg = range(per);
    try {
      const d = A.type === 'meta' ? await buildMeta(A.id, rg) : await buildGoogle(A.id, rg);
      snaps[key] = { ...d, at: new Date().toISOString(), per, key, from: rg.from, to: rg.to };
      console.log(`ok ${key} (${rg.from}..${rg.to}): ${d.camps.length} campaigns`);
    } catch (e) {
      fails++;
      console.error(`FAILED ${key}: ${e.message}`);
      if (prev[key]) snaps[key] = prev[key];
    }
  }
}));
try {
  const [main, tox, google] = await Promise.all([metaBudgets(ACC.main.id), metaBudgets(ACC.tox.id), googleBudgets(ACC.google.id)]);
  snaps.budgets = { key: 'budgets', at: new Date().toISOString(), main, tox, google };
  console.log('ok budgets');
} catch (e) {
  fails++;
  console.error('FAILED budgets:', e.message);
  if (prev.budgets) snaps.budgets = prev.budgets;
}
try {
  const [main, tox, google] = await Promise.all([metaAds(ACC.main.id), metaAds(ACC.tox.id), googleAds(ACC.google.id)]);
  snaps.ads = { key: 'ads', at: new Date().toISOString(), main, tox, google };
  console.log(`ok ads: main ${main.length}, tox ${tox.length}, google ${google.length}`);
} catch (e) {
  fails++;
  console.error('FAILED ads:', e.message);
  if (prev.ads) snaps.ads = prev.ads;
}

try {
  const [main, tox, google] = await Promise.all([dailyMeta(ACC.main.id), dailyMeta(ACC.tox.id), dailyGoogle(ACC.google.id)]);
  snaps.daily = { key: 'daily', at: new Date().toISOString(), main, tox, google };
  console.log(`ok daily: main ${main.cm.length}/${main.sm.length} rows, tox ${tox.cm.length}/${tox.sm.length}, google ${google.cm.length}/${google.sm.length}, days ${main.d[0]}..${main.d[main.d.length - 1]}`);
} catch (e) {
  fails++;
  console.error('FAILED daily:', e.message);
  if (prev.daily) snaps.daily = prev.daily;
}

if (!Object.keys(snaps).length) { console.error('Nothing fetched; keeping the previous file.'); process.exit(1); }
const payload = JSON.stringify({ snaps });
console.log(`payload ${(payload.length / 1024).toFixed(0)} KB`);
await writeFile(OUT, JSON.stringify(await encrypt({ snaps })));
console.log(`wrote data.enc.json (${fails} failures)`);
