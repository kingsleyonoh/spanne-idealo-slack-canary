#!/usr/bin/env node
// Spanne Slack canary: once a day, checks up to 5 products on idealo through the Spanne API and posts to Slack
// when a competitor undercuts you or the cheapest offer moves. Node 18 or newer, no packages.
//
//   SPANNE_API_KEY       your key (without one, only the public demo products answer)
//   SLACK_WEBHOOK_URL    a Slack incoming webhook; without it the message is printed instead
//   SPANNE_OWN_SHOP_ID   your idealo shop ID, for your rank and gap (optional)
//   SPANNE_COUNTRY       de, at, fr, it, es or uk (default de)
//   SPANNE_PRODUCTS      the products file (default products.txt): one per line, an EAN or an idealo product ID
//   SPANNE_STATE_FILE    where the last run's cheapest prices are kept (default .spanne-canary.json)
import { readFile, writeFile } from 'node:fs/promises';

const API = (process.env.SPANNE_API_URL ?? 'https://api.spanne.dev').replace(/\/$/, '');
const KEY = (process.env.SPANNE_API_KEY ?? '').trim();
const COUNTRY = (process.env.SPANNE_COUNTRY ?? 'de').trim().toLowerCase() || 'de';
const OWN = (process.env.SPANNE_OWN_SHOP_ID ?? '').trim();
const SLACK = (process.env.SLACK_WEBHOOK_URL ?? '').trim();
const STATE = process.env.SPANNE_STATE_FILE ?? '.spanne-canary.json';
const MAX = 5;

const known = (cents) => Number.isSafeInteger(cents) && cents > 0;
const money = (cents, cur) => (Number.isSafeInteger(cents) && cents >= 0 ? `${(cents / 100).toFixed(2)} ${cur === 'GBP' ? 'GBP' : 'EUR'}` : '?');

async function readState(file) {
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`Ignoring invalid state in ${file}; starting fresh.`);
      return {};
    }
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (known(v)) clean[k] = v;
    }
    return clean;
  } catch {
    console.warn(`Ignoring unreadable JSON state in ${file}; starting fresh.`);
    return {};
  }
}

/** "ean:..." or "id:...", or bare digits: 12 to 14 digits is an EAN, anything shorter an idealo product ID (use "ean:" for EAN-8). */
function parseLine(line) {
  const s = line.replace(/#.*/, '').trim();
  if (!s) return null;
  const m = /^(ean|id):\s*(\d+)$/i.exec(s);
  if (m) {
    const kind = m[1].toLowerCase();
    const value = m[2];
    if (kind === 'ean' && (value.length < 8 || value.length > 14)) {
      throw new Error(`EAN must be 8 to 14 digits: "${s}"`);
    }
    return { kind, value };
  }
  if (/^\d{12,14}$/.test(s)) return { kind: 'ean', value: s };
  if (/^\d{1,11}$/.test(s)) return { kind: 'id', value: s };
  throw new Error(`Not an EAN or idealo product ID: "${s}"`);
}

async function offers(p) {
  const path = p.kind === 'ean' ? `/v1/products/by-ean/${p.value}/offers` : `/v1/products/${p.value}/offers`;
  const q = new URLSearchParams({ country: COUNTRY, ...(OWN ? { ownShopId: OWN } : {}) });
  const res = await fetch(`${API}${path}?${q}`, { headers: KEY ? { authorization: `Bearer ${KEY}` } : {}, signal: AbortSignal.timeout(90_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${p.kind} ${p.value}: HTTP ${res.status} ${body?.error?.message ?? body?.message ?? ''}`.trim());
  if (!body?.product || typeof body.product !== 'object') {
    throw new Error(`${p.kind} ${p.value}: unexpected response from Spanne API`);
  }
  return body.product;
}

const products = (await readFile(process.env.SPANNE_PRODUCTS ?? 'products.txt', 'utf8')).split(/\r?\n/).map(parseLine).filter(Boolean);
if (!products.length) throw new Error('The products file lists no products.');
if (products.length > MAX) console.warn(`Only the first ${MAX} products are checked.`);
const last = await readState(STATE);
const next = {};
const lines = [];
let errors = 0;

for (const p of products.slice(0, MAX)) {
  const key = `${COUNTRY}:${p.kind}:${p.value}`;
  let pr;
  try { pr = await offers(p); } catch (err) { errors++; lines.push(`:warning: ${err.message}`); continue; }
  const label = typeof pr.title === 'string' && pr.title.trim() ? pr.title.trim() : p.value;
  const name = `*${label}*`;
  const status = typeof pr.status === 'string' ? pr.status : 'ok';
  if (status === 'no_offers') {
    lines.push(`${name}: no offers on idealo right now.`);
    continue;
  }
  if (status !== 'ok' && status !== 'own_offer_missing') {
    lines.push(`${name}: price check unavailable (${status.replace(/_/g, ' ')}).`);
    continue;
  }

  const comps = Array.isArray(pr.competitors) ? pr.competitors : [];
  const knownComps = comps.filter((c) => known(c?.totalCents));
  const top = knownComps.length
    ? knownComps.reduce((best, c) => (c.totalCents < best.totalCents ? c : best))
    : comps[0];

  const rank = Number.isSafeInteger(pr.own?.rank) && pr.own.rank > 0 ? pr.own.rank : null;
  const ownTotal = known(pr.own?.totalCents) ? pr.own.totalCents : null;
  const ownPrice = known(pr.own?.priceCents) ? pr.own.priceCents : null;

  if (!top) {
    if (OWN && status === 'ok' && (rank === 1 || ownTotal != null)) continue;
    lines.push(`${name}: no competing offers on idealo right now.`);
    continue;
  }

  const topSeller = top.seller ?? top.shopName ?? '?';
  const topKnown = known(top.totalCents);
  if (topKnown) next[key] = top.totalCents;
  const cheapest = topKnown
    ? `${topSeller} at ${money(top.totalCents, pr.currency)} with shipping`
    : `${topSeller} (shipping unknown${known(top.priceCents) ? `, item ${money(top.priceCents, pr.currency)}` : ''})`;

  if (OWN) {
    if (status === 'own_offer_missing' || (ownTotal == null && ownPrice == null && rank == null)) {
      const missing = pr.listRead === 'capped'
        ? "your shop isn't in the cheapest 800 offers."
        : "your shop isn't listed.";
      lines.push(`${name}: ${missing} Cheapest: ${cheapest}.`);
    } else if (ownTotal == null) {
      const itemPart = ownPrice != null ? ` (item ${money(ownPrice, pr.currency)})` : '';
      lines.push(`${name}: your shop's shipping is unknown${itemPart}, so delivered-total rank isn't available. Cheapest: ${cheapest}.`);
    } else if (!topKnown) {
      if (rank != null && rank > 1) {
        lines.push(`${name}: you're #${rank} at ${money(ownTotal, pr.currency)}; cheapest competitor: ${cheapest}.`);
      }
    } else {
      const diff = ownTotal - top.totalCents;
      const at = rank != null ? `you're #${rank} at ${money(ownTotal, pr.currency)}` : `your delivered total is ${money(ownTotal, pr.currency)}`;
      if (diff > 0) {
        lines.push(`${name}: ${at}, ${money(diff, pr.currency)} above ${cheapest}.`);
      } else if (diff === 0 && rank !== 1) {
        lines.push(`${name}: ${at}, tied on delivered total with ${cheapest}.`);
      } else if (diff < 0 && rank != null && rank > 1) {
        lines.push(`${name}: ${at} (cheapest competitor: ${cheapest}).`);
      }
    }
  }

  const before = last[key];
  if (topKnown && known(before) && before !== top.totalCents) {
    lines.push(`${name}: cheapest moved from ${money(before, pr.currency)} to ${money(top.totalCents, pr.currency)} (${cheapest}).`);
  }
}

await writeFile(STATE, JSON.stringify({ ...last, ...next }, null, 1));
if (!lines.length) {
  const n = Math.min(products.length, MAX);
  console.log(`All quiet: ${n} product${n === 1 ? '' : 's'} checked on idealo ${COUNTRY}, nothing to report.`);
} else {
  const text = `Spanne canary, idealo ${COUNTRY}:\n${lines.map((l) => `• ${l}`).join('\n')}`;
  if (!SLACK) console.log(text);
  else {
    const res = await fetch(SLACK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error(`Slack answered HTTP ${res.status}`);
    console.log(`Posted ${lines.length} line(s) to Slack.`);
  }
}
process.exitCode = errors ? 1 : 0;
