// Rival airlines renting stands at your hubs. Only tenants pay: rival flights into
// a hub without a lease keep landing for free. No DOM in here.
import { AIRPORT_BY_ID } from './data/airports.js';
import { AIRCRAFT, AMENITY_INCOME } from './data/catalog.js';
import { airlineKey } from './partnerships.js';
import { routeEconomy, marketOverlap } from './rivals.js';

export const TENANT_FEES = {
  low: { name: 'Low', rate: 0.7 },
  standard: { name: 'Standard', rate: 1 },
  high: { name: 'High', rate: 1.4 },
};
export const TENANT_TERMS = [14, 30];
export const TENANT_REQUEST_DAYS = 3;
export const TENANT_REQUEST_CHANCE = 0.15;
const freshTenancy = () => ({ stands: 0, fee: 'standard', auto: false });

export const tenancyOf = (hub) => hub?.tenancy || freshTenancy();
export const tenantFee = (hub) => (TENANT_FEES[tenancyOf(hub).fee] || TENANT_FEES.standard).rate;
export const tenantLeasesAt = (s, hubId) => (s.tenants?.leases || []).filter((l) => l.hub === hubId);
export const tenantRequestsAt = (s, hubId) => (s.tenants?.requests || []).filter((q) => q.hub === hubId);
export const letStands = (s, hubId) => tenantLeasesAt(s, hubId).length;
export const tenantDaysLeft = (s, lease) => Math.max(0, lease.end - s.day);

// One day of airport income from a tenant's route. `day` holds the `flights`, `pax`
// and `grounded` values routeEconomy returns for the rival route.
export function tenantIncome(hub, typeId, day) {
  const type = AIRCRAFT[typeId], operating = AIRPORT_BY_ID[hub.id].market.operating;
  const rent = 4 * type.fee * operating;
  const flying = !day.grounded;
  const landing = flying ? ((day.flights || 0) / 2) * type.fee * operating * tenantFee(hub) : 0;
  const shops = flying ? ((day.pax || 0) / 2) * AMENITY_INCOME[hub.levels.amenities] * 0.5 : 0;
  return { rent, landing, shops, total: rent + landing + shops };
}

// The lease a rival route holds at one of your hubs, if any.
export function tenantLeaseFor(s, rv, rr) {
  const key = airlineKey(rv);
  return (s.tenants?.leases || []).find((l) => l.rivalId === rv.id && l.airlineKey === key && l.from === rr.hub && l.hub === rr.dest) || null;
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
  return hub && found ? tenantIncome(hub, found.rr.type, routeEconomy(s, found.rv, found.rr)) : null;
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
    s.tenants.leases ??= []; s.tenants.requests ??= []; s.tenants.nextId ??= 1;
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
  // Offered stands nobody has let or asked for yet.
  openStands(hubId) {
    const hub = this.hub(hubId);
    return hub ? Math.max(0, tenancyOf(hub).stands - letStands(this.state, hubId) - tenantRequestsAt(this.state, hubId).length) : 0;
  },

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
    let extra = -(stands - letStands(s, hubId) - tenantRequestsAt(s, hubId).length);
    for (let i = s.tenants.requests.length - 1; i >= 0 && extra > 0; i--) if (s.tenants.requests[i].hub === hubId) { s.tenants.requests.splice(i, 1); extra--; }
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
    const lease = { id: q.id, hub: q.hub, rivalId: q.rivalId, airlineKey: q.airlineKey, name: q.name, from: q.from, type: q.type,
      days: q.days, start: s.day, end: s.day + q.days, yesterday: null, earned: 0 };
    s.tenants.leases.push(lease);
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
    for (const l of [...s.tenants.leases]) {
      if (!this.hub(l.hub)) s.tenants.leases = s.tenants.leases.filter((x) => x !== l);
      else if (!this.tenantRival(l)) this.endTenantLease(l, `${l.name} has closed down`);
      else if (!this.tenantRoute(l)) this.endTenantLease(l, `${l.name} withdrew from ${l.from}–${l.hub}`);
      else if (s.day >= l.end) this.endTenantLease(l, 'the term is over', '');
    }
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
      const income = tenantIncome(hub, rr.type, routeEconomy(s, rv, rr));
      s.money += income.total;
      s.today.rev += income.total;
      s.today.tenants = (s.today.tenants || 0) + income.total;
      // Per-hub breakdown for the Finance page; copied to s.yesterday with the rest of the ledger.
      const byHub = (s.today.tenantHubs ||= {});
      addIncome(byHub[lease.hub] ||= emptyIncome(), income);
      lease.yesterday = { rent: income.rent, landing: income.landing, shops: income.shops, total: income.total };
      lease.earned = (lease.earned || 0) + income.total;
      rr.tenantDay = (rr.tenantDay || 0) + income.total;
    }
  },
  // Start of each day: tidy up, then rivals flying into a hub with an open stand may ask for it.
  stepTenants() {
    this.migrateTenants();
    this.reviewTenants();
    const s = this.state;
    for (const hub of s.hubs) {
      for (const rv of s.rivals) {
        if (this.openStands(hub.id) <= 0) break;
        if (!rv.hub) continue;
        const rr = rv.routes.find((r) => r.dest === hub.id);
        if (!rr) continue;
        const key = airlineKey(rv);
        const mine = (x) => x.hub === hub.id && x.rivalId === rv.id && x.airlineKey === key;
        if (s.tenants.leases.some(mine) || s.tenants.requests.some(mine)) continue;
        if (this.rand() >= TENANT_REQUEST_CHANCE) continue;
        const days = TENANT_TERMS[this.rand() < 0.5 ? 0 : 1];
        const q = { id: s.tenants.nextId++, hub: hub.id, rivalId: rv.id, airlineKey: key, name: rv.name, from: rr.hub, type: rr.type,
          days, made: s.day, expires: s.day + TENANT_REQUEST_DAYS };
        s.tenants.requests.push(q);
        this._rev++;
        if (tenancyOf(hub).auto) this.autoAnswer(q);
        else this.emit('toast', { text: `${rv.name} asks to rent a stand at ${hub.id} for ${days} days`, kind: 'goal', at: hub.id, target: { kind: 'hub', id: hub.id } });
      }
    }
  },
};
