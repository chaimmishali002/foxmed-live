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
const PER = ['this_month', 'last_7d', 'last_30d'];
const ITER = 250000;

const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = v => Math.round(n(v) * 100) / 100;
const clean = s => String(s || '').replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function windsor(connector, account, fields, datePreset) {
  const u = new URL(`https://connectors.windsor.ai/${connector}`);
  u.searchParams.set('api_key', KEY);
  u.searchParams.set('fields', fields.join(','));
  u.searchParams.set('date_preset', datePreset);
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
for (const [acc, A] of Object.entries(ACC)) {
  for (const per of PER) {
    const key = `${acc}_${per}`;
    try {
      const d = A.type === 'meta' ? await buildMeta(A.id, per) : await buildGoogle(A.id, per);
      snaps[key] = { ...d, at: new Date().toISOString(), per, key };
      console.log(`ok ${key}: ${d.camps.length} campaigns`);
    } catch (e) {
      fails++;
      console.error(`FAILED ${key}: ${e.message}`);
      if (prev[key]) snaps[key] = prev[key];
    }
  }
}
try {
  snaps.budgets = { key: 'budgets', at: new Date().toISOString(), main: await metaBudgets(ACC.main.id), tox: await metaBudgets(ACC.tox.id), google: await googleBudgets(ACC.google.id) };
  console.log('ok budgets');
} catch (e) {
  fails++;
  console.error('FAILED budgets:', e.message);
  if (prev.budgets) snaps.budgets = prev.budgets;
}

if (!Object.keys(snaps).length) { console.error('Nothing fetched; keeping the previous file.'); process.exit(1); }
await writeFile(OUT, JSON.stringify(await encrypt({ snaps })));
console.log(`wrote data.enc.json (${fails} failures)`);
