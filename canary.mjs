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
const KEY = process.env.SPANNE_API_KEY ?? '';
const COUNTRY = process.env.SPANNE_COUNTRY ?? 'de';
const OWN = process.env.SPANNE_OWN_SHOP_ID ?? '';
const SLACK = process.env.SLACK_WEBHOOK_URL ?? '';
const STATE = process.env.SPANNE_STATE_FILE ?? '.spanne-canary.json';
const MAX = 5;

const money = (cents, cur) => (cents == null ? '?' : `${(cents / 100).toFixed(2)} ${cur === 'GBP' ? 'GBP' : 'EUR'}`);

/** "ean:..." or "id:...", or bare digits: 12 to 14 digits is an EAN, anything shorter an idealo product ID. */
function parseLine(line) {
  const s = line.replace(/#.*/, '').trim();
  if (!s) return null;
  const m = /^(ean|id):\s*(\d+)$/i.exec(s);
  if (m) return { kind: m[1].toLowerCase(), value: m[2] };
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
  return body.product;
}

const products = (await readFile(process.env.SPANNE_PRODUCTS ?? 'products.txt', 'utf8')).split(/\r?\n/).map(parseLine).filter(Boolean);
if (!products.length) throw new Error('The products file lists no products.');
if (products.length > MAX) console.warn(`Only the first ${MAX} products are checked.`);
const last = JSON.parse(await readFile(STATE, 'utf8').catch(() => '{}'));
const next = {};
const lines = [];
let errors = 0;

for (const p of products.slice(0, MAX)) {
  const key = `${COUNTRY}:${p.kind}:${p.value}`;
  let pr;
  try { pr = await offers(p); } catch (err) { errors++; lines.push(`:warning: ${err.message}`); continue; }
  const top = pr.competitors?.[0];
  const name = `*${pr.title ?? p.value}*`;
  if (!top) { lines.push(`${name}: no competing offers on idealo right now.`); continue; }
  next[key] = top.totalCents;
  const cheapest = `${top.seller} at ${money(top.totalCents, pr.currency)} with shipping`;
  if (OWN) {
    if (pr.own?.rank == null) lines.push(`${name}: your shop isn't listed. Cheapest: ${cheapest}.`);
    else if (pr.own.rank > 1) lines.push(`${name}: you're #${pr.own.rank} at ${money(pr.own.totalCents, pr.currency)}, ${money(pr.own.totalCents - top.totalCents, pr.currency)} above ${cheapest}.`);
  }
  const before = last[key];
  if (before != null && before !== top.totalCents) {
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
