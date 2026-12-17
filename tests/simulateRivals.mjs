// Reproducible balance audit: npm run test:rivals-sim
// With `-- --stands` every player hub offers two stands to rivals at standard fees and accepts
// every request, so the tenant trade can be compared with the plain run.
import { writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { geoDistance } from 'd3-geo';
import { AIRPORTS, AIRPORT_BY_ID } from '../src/data/airports.js';
import { AIRCRAFT, AIRCRAFT_LIST, PLANE_CAP } from '../src/data/catalog.js';
import { createRivals, stepRivals, rivalHubIds, routeEconomy } from '../src/rivals.js';
import { airlineKey } from '../src/partnerships.js';
import { standsOpen, tenantLeaseFor } from '../src/tenants.js';
const STANDS = process.argv.includes('--stands');
const playerHub = (id) => STANDS ? { id, levels: { terminal: 4, amenities: 2 }, tenancy: { stands: 2, fee: 'standard', auto: true } } : { id };
// The player's side of the trade without the game object: accept every wish, end leases on time,
// and pay each lease the charge its route economics book (closeTenantDay).
function settleStands(s, stats) {
  const route = (l) => s.rivals.find((rv) => rv.id === l.rivalId && rv.hub && airlineKey(rv) === l.airlineKey)?.routes.find((r) => r.hub === l.from && r.dest === l.hub);
  s.tenants.leases = s.tenants.leases.filter((l) => route(l) && s.day < l.end);
  for (const rv of s.rivals) for (const rr of rv.hub ? rv.routes : []) {
    const wish = rr.standWish; delete rr.standWish;
    if (!wish) continue;
    const lease = tenantLeaseFor(s, rv, rr);
    if (lease) { if (wish.renew) { lease.end += wish.days; stats.renewals++; } continue; }
    if (standsOpen(s, rr.dest) <= 0) continue;
    s.tenants.leases.push({ id: s.tenants.nextId++, hub: rr.dest, rivalId: rv.id, airlineKey: airlineKey(rv), from: rr.hub, type: rr.type, start: s.day, end: s.day + wish.days });
    stats.leases++;
  }
  for (const l of s.tenants.leases) {
    const rv = s.rivals.find((x) => x.id === l.rivalId), rr = route(l), charge = routeEconomy(s, rv, rr).tenant.total;
    rr.tenantDay = (rr.tenantDay || 0) + charge; stats.income += charge; stats.leaseDays++;
  }
}
const dist = (a, b) => geoDistance([a.lon, a.lat], [b.lon, b.lat]) * 6371;
const runs = [];
for (const home of ['LHR', 'DEN', 'NBO', 'AKL']) for (const diff of ['easy', 'normal', 'hard']) {
  let seed = 14117 + home.charCodeAt(0);
  const rand = () => { let t = seed = (seed + 0x6d2b79f5) | 0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const s = { day: 0, diff, hubs: [playerHub(home)], routes: [], planes: [], events: [], fuel: 1, rep: 85, rivals: [], tenants: { leases: [], requests: [], nextId: 1 } };
  const stands = { leases: 0, renewals: 0, leaseDays: 0, income: 0 };
  s.rivals = createRivals(s, rand);
  let routeId = 0;
  const develop = (id) => {
    for (const a of AIRPORTS.filter((a) => a.id !== id && dist(a, AIRPORT_BY_ID[id]) < 6200).sort((a, b) => b.size - a.size).slice(0, 12)) {
      const km = dist(a, AIRPORT_BY_ID[id]), t = AIRCRAFT_LIST.find((t) => t.seats >= 180 && t.range >= km);
      const r = { id: ++routeId, hub: id, dest: a.id, price: 0.7, hot: 8, yesterday: { pax: 1000, flights: 8 } };
      s.routes.push(r); s.planes.push({ routeId: r.id, type: t.id, phase: 'home' });
    }
  };
  develop(home);
  let warnings = 0, wars = 0, recoveries = 0, peakLosses = 0;
  for (let day = 1; day <= 360; day++) {
    s.day = day; s.fuel = 1 + Math.sin(day / 19) * 0.25;
    if ([90, 180].includes(day)) {
      const owned = new Set([...s.hubs.map((h) => h.id), ...s.rivals.flatMap(rivalHubIds)]);
      const next = AIRPORTS.filter((a) => a.size >= 4 && !owned.has(a.id)).sort((a, b) => dist(a, AIRPORT_BY_ID[home]) - dist(b, AIRPORT_BY_ID[home]))[0];
      if (next) { s.hubs.push(playerHub(next.id)); develop(next.id); }
    }
    s.events = day % 60 < 4 ? [{ type: 'fuelSpike', start: day - day % 60, days: 4 }] : [];
    if (day >= 110 && day < 116) s.events.push({ type: 'storm', airport: s.rivals[0].hub, start: 110, days: 6 });
    const before = s.rivals.map((r) => r.profit);
    const news = stepRivals(s, rand);
    if (STANDS) settleStands(s, stands);
    wars += news.filter((n) => /Price war/.test(n.text)).length;
    warnings += news.filter((n) => /Seeking a buyer/.test(n.text)).length;
    recoveries += s.rivals.filter((r, i) => before[i] < 0 && r.profit >= 0).length;
    peakLosses = Math.max(peakLosses, s.rivals.filter((r) => r.profit < 0).length);
    const owned = [...s.hubs.map((h) => h.id), ...s.rivals.flatMap(rivalHubIds)];
    assert.equal(new Set(owned).size, owned.length);
    for (const rv of s.rivals) {
      assert.ok(Number.isFinite(rv.cash) && Number.isFinite(rv.profit));
      for (const h of rv.hubs) assert.ok(rv.routes.filter((r) => r.hub === h.id).length <= PLANE_CAP[h.level]);
      for (const r of rv.routes) assert.ok(dist(AIRPORT_BY_ID[r.hub], AIRPORT_BY_ID[r.dest]) <= AIRCRAFT[r.type].range);
    }
  }
  const result = { home, difficulty: diff, days: 360, survivors: s.rivals.filter((r) => r.hub).length, failures: s.rivalsDown || 0,
    hubs: s.rivals.map((r) => r.hubs.length), routes: s.rivals.map((r) => r.routes.length), wars, warnings, recoveries, peakLosses,
    cashMillions: s.rivals.map((r) => Math.round(r.cash / 1e6)), profitsThousands: s.rivals.map((r) => Math.round(r.profit / 1000)),
    ...(STANDS ? { stands: { leases: stands.leases, renewals: stands.renewals, leaseDays: stands.leaseDays, incomePerLeaseDay: Math.round(stands.income / Math.max(1, stands.leaseDays)) } } : {}) };
  assert.ok(result.survivors >= 3, `${home} ${diff}: too many failures`);
  assert.ok(result.hubs.filter((n) => n > 1).length >= 3, `${home} ${diff}: growth stalled`);
  runs.push(result);
  console.log(`${home} ${diff}: ${result.survivors} survivors, ${result.hubs.join('/')} hubs, ${wars} wars, ${recoveries} recoveries${STANDS ? `, ${stands.leases} leases, ${stands.renewals} renewals, $${result.stands.incomePerLeaseDay.toLocaleString()} per lease-day` : ''}`);
}
await mkdir(new URL('../reports/rivals-pass/', import.meta.url), { recursive: true });
await writeFile(new URL(`../reports/rivals-pass/balance-audit${STANDS ? '-stands' : ''}.json`, import.meta.url), JSON.stringify({ scenario: `360 days against a growing three-hub player at 70% fares, fuel swings, fuel spikes and a six-day hub closure${STANDS ? '; each player hub lets up to two stands at standard fees' : ''}`, runs }, null, 2));
