// Rival airlines renting stands at your hubs. Only tenants pay: rival flights into
// a hub without a lease keep landing for free. No DOM in here.
import { AIRPORT_BY_ID } from './data/airports.js';
import { AIRCRAFT, AMENITY_INCOME } from './data/catalog.js';
import { airlineKey, agreementActive } from './partnerships.js';
import { routeEconomy, marketOverlap } from './rivals.js';
import { closedBy } from './events.js';

export const TENANT_FEES = {
  low: { name: 'Low', rate: 0.7 },
  standard: { name: 'Standard', rate: 1 },
  high: { name: 'High', rate: 1.4 },
};
export const TENANT_TERMS = [14, 30];
export const TENANT_REQUEST_DAYS = 3;

// Tuning for the stand trade. Charges: rent is this many times the aircraft's landing fee a day;
// the hub's fee level scales both rent and landing fees.
export const TENANT_RENT = 3;
export const TENANT_SHOP_SHARE = 0.5;
// What a tenant gets: your terminal's demand bonus at your end (the same +15% a terminal level
// your own routes get, see UPGRADES.terminal) and a quicker turnaround there.
export const TENANT_TERMINAL_DEMAND = 0.15;
export const TENANT_TURNAROUND_CUT = 10;
export const TENANT_TURNAROUND_FLOOR = 30;
// A tenant's extra frequency and visibility press a little harder on your overlapping routes.
export const TENANT_PRESSURE = 1.1;
// Rival decisions: the steady daily gain a lease must add before an airline asks, how long it
// waits after an unanswered or declined request, and how early it asks to renew.
export const TENANT_MIN_GAIN = 2000;
export const TENANT_RETRY_DAYS = 14;
export const TENANT_RENEW_NOTICE = 3;
export const [TENANT_EVENT_DAYS, TENANT_STEADY_DAYS] = TENANT_TERMS;
// Ending a lease early: the player pays the rival this many days of the lease's stand rent and
// loses a little reputation, and the airline asks for no stand at that hub for a while.
export const TENANT_EVICT_DAYS = 5;
export const TENANT_EVICT_REP = -1;
export const TENANT_EVICT_BAR_DAYS = 14;
// An airline with an active interline agreement with you pays this much less stand rent.
export const TENANT_PARTNER_DISCOUNT = 0.2;

const freshTenancy = () => ({ stands: 0, fee: 'standard', auto: false });

export const tenancyOf = (hub) => hub?.tenancy || freshTenancy();
export const tenantFee = (hub) => (TENANT_FEES[tenancyOf(hub).fee] || TENANT_FEES.standard).rate;
export const tenantLeasesAt = (s, hubId) => (s.tenants?.leases || []).filter((l) => l.hub === hubId);
export const tenantRequestsAt = (s, hubId) => (s.tenants?.requests || []).filter((q) => q.hub === hubId);
export const letStands = (s, hubId) => tenantLeasesAt(s, hubId).length;
export const tenantDaysLeft = (s, lease) => Math.max(0, lease.end - s.day);
// Offered stands nobody has let or asked for yet. A renewal keeps the stand its lease already holds.
export function standsOpen(s, hubId) {
  const hub = s.hubs.find((h) => h.id === hubId);
  if (!hub) return 0;
  return Math.max(0, tenancyOf(hub).stands - letStands(s, hubId) - tenantRequestsAt(s, hubId).filter((q) => !q.renew).length);
}

// Whether a rival has an active interline agreement with you (the latest one for this airline).
export function tenantPartner(s, rv) {
  if (!rv) return false;
  const key = airlineKey(rv);
  const a = (s.partnerships?.agreements || []).filter((x) => x.rivalId === rv.id && x.airlineKey === key).at(-1);
  return !!a && agreementActive(s, a);
}

// One day of airport income from a tenant's route. `day` holds the `flights`, `pax`
// and `grounded` values routeEconomy works out for the rival route. routeEconomy books
// this same amount as the tenant's cost, so the player is paid what the rival is charged.
// A grounded day (either end closed by a storm or strike) pays stand rent only.
// `partner` takes TENANT_PARTNER_DISCOUNT off the rent; `discount` is the amount let off.
export function tenantIncome(hub, typeId, day, partner = false) {
  const type = AIRCRAFT[typeId], price = type.fee * AIRPORT_BY_ID[hub.id].market.operating * tenantFee(hub);
  const full = TENANT_RENT * price, discount = partner ? full * TENANT_PARTNER_DISCOUNT : 0, rent = full - discount;
  const flying = !day.grounded;
  const landing = flying ? ((day.flights || 0) / 2) * price : 0;
  const shops = flying ? ((day.pax || 0) / 2) * AMENITY_INCOME[hub.levels?.amenities || 0] * TENANT_SHOP_SHARE : 0;
  return { rent, landing, shops, total: rent + landing + shops, discount };
}
// Demand multiplier and average turnaround of a route holding a stand at `hub` (one end of the route).
export const tenantDemand = (hub) => 1 + TENANT_TERMINAL_DEMAND * ((hub.levels?.terminal || 1) - 1);
export const tenantTurnaround = (type) => (type.turnaround + Math.max(TENANT_TURNAROUND_FLOOR, type.turnaround - TENANT_TURNAROUND_CUT)) / 2;

// The lease a rival route holds at one of your hubs, if any.
export function tenantLeaseFor(s, rv, rr) {
  const leases = s.tenants?.leases;
  if (!leases?.length) return null;
  const key = airlineKey(rv), from = rr.hub || rv.hub;
  return leases.find((l) => l.rivalId === rv.id && l.airlineKey === key && l.from === from && l.hub === rr.dest) || null;
}
// The request a rival route has open at one of your hubs, if any.
export function tenantRequestFor(s, rv, rr) {
  const key = airlineKey(rv), from = rr.hub || rv.hub;
  return (s.tenants?.requests || []).find((q) => q.rivalId === rv.id && q.airlineKey === key && q.from === from && q.hub === rr.dest) || null;
}
// Your hub at the far end of a rival route when that route holds (or, with `tenant`, is
// quoted with) a stand there. `tenant`: undefined = the actual lease, true/false = forced.
export function tenantHubFor(s, rv, rr, tenant) {
  if (tenant === false) return null;
  const hub = s.hubs?.find((h) => h.id === rr.dest);
  if (!hub) return null;
  return tenant === true || tenantLeaseFor(s, rv, rr) ? hub : null;
}

// An airline that was evicted from a hub stays away until its bar runs out.
export function tenantBarred(s, rv, hubId) {
  const key = airlineKey(rv);
  return (s.tenants?.barred || []).some((b) => b.hub === hubId && b.rivalId === rv.id && b.airlineKey === key && s.day < b.until);
}
// Stand rent alone for a lease, at today's fee level and partner terms. Traffic doesn't change it.
export function tenantRent(s, lease) {
  const hub = s.hubs.find((h) => h.id === lease.hub);
  if (!hub) return 0;
  const rv = s.rivals.find((r) => r.id === lease.rivalId);
  const partner = !!rv && airlineKey(rv) === lease.airlineKey && tenantPartner(s, rv);
  return tenantIncome(hub, lease.type, { grounded: true }, partner).rent;
}
// Different airlines holding a stand at any of your hubs right now.
const airlinesHosted = (s) => new Set((s.tenants?.leases || []).map((l) => l.airlineKey)).size;

const CLOSURE = { storm: 'a storm', strike: 'a ground crew strike' };
// Why a lease pays only stand rent: an airport at either end of its route closed by a storm or
// strike, today or on the closed day. Null when nothing is closed.
export function tenantClosure(s, lease) {
  const now = closedBy(s, lease.hub) || closedBy(s, lease.from);
  const c = now ? { when: 'today', airport: now.airport, type: now.type } : lease.yesterday?.closed ? { when: 'yesterday', ...lease.yesterday.closed } : null;
  return c && { ...c, text: `${c.airport} ${c.when === 'today' ? 'is' : 'was'} closed by ${CLOSURE[c.type] || 'a closure'}, so no flights landed: only stand rent ${c.when === 'today' ? 'is due today' : 'was paid yesterday'}` };
}

// ---------- read-only views for the interface (pure, testable under Node) ----------

export const TENANT_REQUEST_WARN_DAYS = 1; // a request expiring within this many days needs an answer
export const TENANT_LEASE_WARN_DAYS = 2; // a lease ending within this many days is flagged
const emptyIncome = () => ({ rent: 0, landing: 0, shops: 0, total: 0 });
const addIncome = (a, b) => { a.rent += b.rent || 0; a.landing += b.landing || 0; a.shops += b.shops || 0; a.total += b.total || 0; return a; };

// The rival and its route behind a lease or request, while it is still the same airline flying the same route.
export function tenantRivalRoute(s, x) {
  const rv = x && s.rivals.find((r) => r.id === x.rivalId);
  if (!rv?.hub || airlineKey(rv) !== x.airlineKey) return null;
  const rr = rv.routes.find((r) => r.hub === x.from && r.dest === x.hub);
  return rr ? { rv, rr } : null;
}

// What a lease or request would pay per day at today's traffic, or null if the route is gone.
export function tenantEstimate(s, x) {
  const hub = s.hubs.find((h) => h.id === x.hub), found = tenantRivalRoute(s, x);
  // Quoted with the stand, so a request's estimate includes the extra traffic the lease brings.
  return hub && found ? routeEconomy(s, found.rv, found.rr, { tenant: true }).tenant : null;
}

// Your routes whose market the tenant's route shares, strongest overlap first.
export function tenantOverlaps(s, x) {
  return s.routes.map((route) => ({ route, overlap: marketOverlap(route.hub, route.dest, x.from, x.hub) }))
    .filter((o) => o.overlap > 0).sort((a, b) => b.overlap - a.overlap);
}

// Airport income per hub, split into stand rent, landing fees and shop income.
// 'yesterday' reads the closed day's ledger; 'today' estimates the current leases at today's traffic.
export function tenantIncomeByHub(s, when = 'yesterday') {
  const by = new Map();
  const at = (id) => { if (!by.has(id)) by.set(id, { hub: id, ...emptyIncome() }); return by.get(id); };
  if (when === 'today') {
    for (const l of s.tenants?.leases || []) { const est = tenantEstimate(s, l); if (est) addIncome(at(l.hub), est); }
  } else if (s.yesterday?.tenantHubs) {
    for (const [id, x] of Object.entries(s.yesterday.tenantHubs)) addIncome(at(id), x);
  } else if (s.yesterday?.tenants) {
    // Saves from before the per-hub ledger: rebuild it from what each lease paid yesterday.
    for (const l of s.tenants?.leases || []) if (l.yesterday) addIncome(at(l.hub), l.yesterday);
  }
  return [...by.values()].filter((x) => x.total > 0).sort((a, b) => b.total - a.total || a.hub.localeCompare(b.hub));
}

// The stands one rival rents at your hubs: where, how long is left and what it paid yesterday.
export function rivalStands(s, rv) {
  const key = airlineKey(rv);
  return (s.tenants?.leases || []).filter((l) => l.rivalId === rv.id && l.airlineKey === key)
    .map((l) => ({ lease: l, hub: l.hub, from: l.from, daysLeft: tenantDaysLeft(s, l), yesterday: l.yesterday?.total ?? null }))
    .sort((a, b) => a.hub.localeCompare(b.hub));
}

export const tenantActions = {
  migrateTenants() {
    const s = this.state;
    s.tenants ??= {};
    s.tenants.leases ??= []; s.tenants.requests ??= []; s.tenants.nextId ??= 1; s.tenants.barred ??= [];
    // For goals: leases ever started, and the most airlines hosted at once. Old saves count their current leases.
    s.tenants.hosted ??= s.tenants.leases.length;
    s.tenants.peakAirlines ??= airlinesHosted(s);
    for (const h of s.hubs) {
      const t = { ...freshTenancy(), ...h.tenancy };
      if (!TENANT_FEES[t.fee]) t.fee = 'standard';
      t.stands = Math.max(0, Math.floor(+t.stands || 0)); t.auto = !!t.auto;
      h.tenancy = t;
    }
    s.today.tenants ??= 0;
  },
  letStands(hubId) { return letStands(this.state, hubId); },
  // Added to a 'no free gates' message when stands let to other airlines are part of the reason.
  letNote(hubId) { const n = letStands(this.state, hubId); return n ? ` (${n} let to other airlines)` : ''; },
  tenantLeases(hubId) { return tenantLeasesAt(this.state, hubId); },
  tenantRequests(hubId) { return tenantRequestsAt(this.state, hubId); },
  // The rival a lease or request belongs to, while it is still the same airline.
  tenantRival(x) {
    const rv = x && this.rival(x.rivalId);
    return rv?.hub && airlineKey(rv) === x.airlineKey ? rv : null;
  },
  tenantRoute(x) { return this.tenantRival(x)?.routes.find((r) => r.hub === x.from && r.dest === x.hub) || null; },
  openStands(hubId) { return standsOpen(this.state, hubId); },
  // The lease a renewal request would extend, while it still runs.
  renewedLease(q) { return q?.renew ? this.state.tenants.leases.find((l) => l.id === q.renew) || null : null; },

  whyNotTenantStands(hubId, stands) {
    const hub = this.hub(hubId);
    if (!hub) return 'No such hub';
    if (!Number.isInteger(stands) || stands < 0) return 'Choose a number of stands';
    const let_ = letStands(this.state, hubId);
    if (stands < let_) return `${let_} ${let_ === 1 ? 'stand is' : 'stands are'} let at ${hubId}. Wait for a lease to end before offering fewer`;
    const free = this.standCap(hub) - this.planesAt(hubId).length;
    if (stands > free && stands > tenancyOf(hub).stands) return `Only ${free} ${free === 1 ? 'gate is' : 'gates are'} free of your own aircraft at ${hubId}`;
    return null;
  },
  setTenantStands(hubId, stands) {
    const why = this.whyNotTenantStands(hubId, stands);
    if (why) return why;
    const s = this.state, hub = this.hub(hubId);
    hub.tenancy.stands = stands;
    // Requests beyond the stands still on offer are withdrawn, newest first.
    let extra = -(stands - letStands(s, hubId) - tenantRequestsAt(s, hubId).filter((q) => !q.renew).length);
    for (let i = s.tenants.requests.length - 1; i >= 0 && extra > 0; i--) if (s.tenants.requests[i].hub === hubId && !s.tenants.requests[i].renew) { s.tenants.requests.splice(i, 1); extra--; }
    this.changed();
    return null;
  },
  setTenantFee(hubId, fee) {
    const hub = this.hub(hubId);
    if (!hub || !TENANT_FEES[fee]) return 'Choose a fee level';
    hub.tenancy.fee = fee;
    this.changed();
    return null;
  },
  setTenantAuto(hubId, auto) {
    const hub = this.hub(hubId);
    if (!hub) return 'No such hub';
    hub.tenancy.auto = !!auto;
    if (hub.tenancy.auto) for (const q of tenantRequestsAt(this.state, hubId)) this.autoAnswer(q);
    this.changed();
    return null;
  },

  whyNotAcceptTenant(id) {
    const s = this.state, q = s.tenants.requests.find((x) => x.id === id);
    if (!q || q.expires <= s.day) return 'That request is gone';
    if (!this.tenantRoute(q)) return 'That airline no longer flies here';
    if (this.renewedLease(q)) return null;
    const hub = this.hub(q.hub);
    if (tenancyOf(hub).stands <= letStands(s, q.hub)) return `No stand is on offer at ${q.hub}`;
    if (this.planesAt(q.hub).length >= this.planeCap(hub)) return `Every free gate at ${q.hub} is in use by your own aircraft, so the stand can’t be let. Move or sell an aircraft first`;
    return null;
  },
  acceptTenant(id, quiet = false) {
    const why = this.whyNotAcceptTenant(id);
    if (why) return why;
    const s = this.state, q = s.tenants.requests.find((x) => x.id === id);
    s.tenants.requests = s.tenants.requests.filter((x) => x !== q);
    const renewed = this.renewedLease(q);
    if (renewed) {
      renewed.end += q.days; renewed.days = q.days;
      this.emit('toast', { text: `${q.name} renewed its stand at ${q.hub} for ${q.days} more days`, kind: 'good', sound: quiet ? undefined : 'buy', at: q.hub });
      if (!quiet) this.changed(); else this._rev++;
      return null;
    }
    const lease = { id: q.id, hub: q.hub, rivalId: q.rivalId, airlineKey: q.airlineKey, name: q.name, from: q.from, type: q.type,
      days: q.days, start: s.day, end: s.day + q.days, yesterday: null, earned: 0 };
    s.tenants.leases.push(lease);
    s.tenants.hosted = (s.tenants.hosted || 0) + 1;
    s.tenants.peakAirlines = Math.max(s.tenants.peakAirlines || 0, airlinesHosted(s));
    this.emit('toast', { text: `${q.name} now rents a stand at ${q.hub} for ${q.days} days`, kind: 'good', sound: quiet ? undefined : 'buy', at: q.hub, target: { kind: 'hub', id: q.hub } });
    if (!quiet) this.changed(); else this._rev++;
    return null;
  },
  declineTenant(id) {
    const s = this.state;
    s.tenants.requests = s.tenants.requests.filter((q) => q.id !== id);
    this.changed();
    return null;
  },
  // With auto-accept on, a request is settled at once: accepted, or declined with the reason.
  autoAnswer(q) {
    const why = this.whyNotAcceptTenant(q.id);
    if (!why) return this.acceptTenant(q.id, true);
    this.state.tenants.requests = this.state.tenants.requests.filter((x) => x !== q);
    this.emit('toast', { text: `Declined ${q.name}’s request for a stand at ${q.hub}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`, kind: 'bad', at: q.hub, target: { kind: 'hub', id: q.hub } });
    this._rev++;
    return why;
  },

  endTenantLease(lease, reason, kind = 'bad') {
    const s = this.state;
    s.tenants.leases = s.tenants.leases.filter((l) => l !== lease);
    this._rev++;
    this.emit('toast', { text: `${lease.name}’s stand lease at ${lease.hub} ended: ${reason}. The stand is back on offer`, kind, at: lease.hub, target: { kind: 'hub', id: lease.hub } });
  },
  // Ending a lease early: what it costs and why it can't be done now.
  evictQuote(id) {
    const s = this.state, lease = s.tenants?.leases.find((l) => l.id === id);
    if (!lease) return { why: 'That lease has already ended' };
    const rent = tenantRent(s, lease), cost = rent * TENANT_EVICT_DAYS;
    const why = s.money < cost ? 'Not enough cash' : null;
    return { lease, rent, cost, days: TENANT_EVICT_DAYS, rep: TENANT_EVICT_REP, bar: TENANT_EVICT_BAR_DAYS, partner: tenantPartner(s, this.tenantRival(lease)), why };
  },
  // Pays the rival the stand rent for TENANT_EVICT_DAYS, costs reputation, frees the stand at
  // once and keeps the airline from asking for a stand at that hub for TENANT_EVICT_BAR_DAYS.
  evictTenant(id) {
    const q = this.evictQuote(id);
    if (q.why) return q.why;
    const s = this.state, { lease, cost } = q, rv = this.tenantRival(lease);
    s.money -= cost; s.today.cost += cost;
    if (rv) rv.cash += cost;
    this.bumpRep(TENANT_EVICT_REP);
    s.tenants.barred = s.tenants.barred.filter((b) => !(b.hub === lease.hub && b.rivalId === lease.rivalId && b.airlineKey === lease.airlineKey));
    s.tenants.barred.push({ hub: lease.hub, rivalId: lease.rivalId, airlineKey: lease.airlineKey, name: lease.name, until: s.day + TENANT_EVICT_BAR_DAYS });
    // Its other requests at this hub go too, renewals included.
    s.tenants.requests = s.tenants.requests.filter((x) => !(x.hub === lease.hub && x.rivalId === lease.rivalId && x.airlineKey === lease.airlineKey));
    this.endTenantLease(lease, `you ended it early and paid ${lease.name} $${Math.round(cost).toLocaleString()}`, '');
    this.changed();
    return null;
  },
  // Taking an airline over ends its leases and requests at once.
  endTenantsOf(rv, reason) {
    const s = this.state, key = airlineKey(rv);
    if (!s.tenants) return;
    s.tenants.requests = s.tenants.requests.filter((q) => q.rivalId !== rv.id || q.airlineKey !== key);
    for (const l of s.tenants.leases.filter((x) => x.rivalId === rv.id && x.airlineKey === key)) this.endTenantLease(l, reason, '');
  },
  // Leases and requests whose airline or route is gone, or whose time is up.
  reviewTenants() {
    const s = this.state;
    s.tenants.barred = s.tenants.barred.filter((b) => s.day < b.until);
    for (const l of [...s.tenants.leases]) {
      if (!this.hub(l.hub)) s.tenants.leases = s.tenants.leases.filter((x) => x !== l);
      else if (!this.tenantRival(l)) this.endTenantLease(l, `${l.name} has closed down`);
      else if (!this.tenantRoute(l)) this.endTenantLease(l, `${l.name} withdrew from ${l.from}–${l.hub}`);
      else if (s.day >= l.end) this.endTenantLease(l, 'the term is over', '');
    }
    // A renewal still open when its lease ends becomes an ordinary request for the freed stand.
    for (const q of s.tenants.requests) if (q.renew && !this.renewedLease(q)) delete q.renew;
    for (const q of [...s.tenants.requests]) {
      if (this.tenantRoute(q) && this.hub(q.hub) && s.day < q.expires) continue;
      s.tenants.requests = s.tenants.requests.filter((x) => x !== q);
      if (s.day >= q.expires && this.tenantRoute(q)) {
        const full = this.planesAt(q.hub).length >= this.planeCap(this.hub(q.hub));
        this.emit('toast', { text: `${q.name}’s request for a stand at ${q.hub} expired${full ? ': your own aircraft fill every free gate, so it couldn’t be let' : ''}`, at: q.hub, target: { kind: 'hub', id: q.hub } });
      }
    }
  },
  // Called from endOfDay before the day's profit is taken. Credits the player now and leaves
  // the amount on the rival route as `tenantDay`, which the rival ledger debits the next morning.
  closeTenantDay() {
    const s = this.state;
    for (const lease of s.tenants?.leases || []) {
      const rv = this.tenantRival(lease), rr = this.tenantRoute(lease), hub = this.hub(lease.hub);
      if (!rr || !hub) continue;
      // The charge routeEconomy books for the rival route is what the player is paid.
      const economy = routeEconomy(s, rv, rr), income = economy.tenant;
      if (!income) continue;
      s.money += income.total;
      s.today.rev += income.total;
      s.today.tenants = (s.today.tenants || 0) + income.total;
      // Per-hub breakdown for the Finance page; copied to s.yesterday with the rest of the ledger.
      const byHub = (s.today.tenantHubs ||= {});
      addIncome(byHub[lease.hub] ||= emptyIncome(), income);
      const shut = economy.grounded && (closedBy(s, lease.hub) || closedBy(s, lease.from));
      lease.yesterday = { rent: income.rent, landing: income.landing, shops: income.shops, total: income.total, discount: income.discount || 0,
        ...(shut ? { closed: { airport: shut.airport, type: shut.type } } : {}) };
      lease.earned = (lease.earned || 0) + income.total;
      rr.tenantDay = (rr.tenantDay || 0) + income.total;
    }
  },
  // Start of each day, after the rivals have planned: tidy up, then turn the stands rivals
  // decided they want (`standWish` on a route, see reviewStands in rivals.js) into requests.
  stepTenants() {
    this.migrateTenants();
    this.reviewTenants();
    const s = this.state;
    for (const rv of s.rivals) {
      for (const rr of rv.hub ? rv.routes : []) {
        const wish = rr.standWish;
        if (!wish) continue;
        delete rr.standWish;
        const hub = this.hub(rr.dest);
        if (!hub || tenantRequestFor(s, rv, rr)) continue;
        if (!wish.renew && tenantBarred(s, rv, hub.id)) continue;
        const lease = tenantLeaseFor(s, rv, rr), renew = wish.renew && lease ? lease.id : null;
        if (!renew && (lease || standsOpen(s, hub.id) <= 0)) continue;
        const q = { id: s.tenants.nextId++, hub: hub.id, rivalId: rv.id, airlineKey: airlineKey(rv), name: rv.name, from: rr.hub, type: rr.type,
          days: TENANT_TERMS.includes(wish.days) ? wish.days : TENANT_TERMS[0], made: s.day, expires: s.day + TENANT_REQUEST_DAYS, ...(renew ? { renew } : {}) };
        s.tenants.requests.push(q);
        this._rev++;
        if (tenancyOf(hub).auto) this.autoAnswer(q);
        else this.emit('toast', { text: `${rv.name} asks to ${renew ? 'renew its stand' : 'rent a stand'} at ${hub.id} for ${q.days} days`, kind: 'goal', at: hub.id, target: { kind: 'hub', id: hub.id } });
      }
    }
  },
};
