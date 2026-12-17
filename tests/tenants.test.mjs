// Rival airlines renting stands at your hubs. Run with: npm test
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT, AMENITY_INCOME, GOALS, ACHIEVEMENTS } from '../src/data/catalog.js';
import { AIRPORT_BY_ID } from '../src/data/airports.js';
import { routeEconomy, stepRivals, removeRival, competition, standGain, standTerm } from '../src/rivals.js';
import { tenantIncome, TENANT_RENT, TENANT_MIN_GAIN, tenantTurnaround, TENANT_EVICT_DAYS, TENANT_EVICT_BAR_DAYS, TENANT_PARTNER_DISCOUNT, tenantClosure, tenantRent } from '../src/tenants.js';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const { game } = await import('../src/game.js');

const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} != ${y}`);
const realRand = game.rand;
let s, rv, hub;

// London with level-3 gates (7 stands) and two aircraft; Meridian flies Paris–London.
beforeEach(() => {
  game.silent = true; game.rand = realRand;
  game.newGame('LHR');
  s = game.state;
  s.money = 50e6; s.minute = 0; s.day = 0; s.rng = 4242; s.events = []; s.eventsUntil = 1e9; s.contracts = [];
  s.goalsDone = GOALS.map((g) => g.id); s.achDone = ACHIEVEMENTS.map((a) => a.id); s.tut = null;
  hub = s.hubs[0];
  hub.levels = { runway: 4, terminal: 4, gates: 3, amenities: 2, cargo: 0, fuel: 1, marketing: 1 };
  rv = s.rivals[0];
  Object.assign(rv, { name: 'Meridian Air', generation: 'test-meridian', hub: 'CDG', hubs: [{ id: 'CDG', level: 4 }], cash: 20e6, rep: 60,
    routes: [{ hub: 'CDG', dest: 'LHR', type: 'heron', price: 1, service: 'balanced', cabin: 0, age: 0, lossDays: 0 }], next: 1e6, nextHub: 1e6 });
  s.rivals = [rv];
  const r = game.addRoute('LHR', 'MAD');
  for (let i = 0; i < 2; i++) game.assign(game.createPlane('kestrel', false, 'LHR').id, r.id, true);
  game._rev++;
});
afterEach(() => { game.rand = realRand; game.silent = false; });

// A request from Meridian: the stand its planning turn decided it wants, filed the next morning.
function request(days = 14) {
  rv.routes[0].standWish = { days };
  game.stepTenants();
  return s.tenants.requests.at(-1);
}
// A Heron route into London from each of these airports (Madrid flies a Kestrel), one airline each.
function rivalsInto(froms) {
  s.rivals = froms.map((from, i) => ({ ...structuredClone(rv), id: i + 1, name: `Airline ${from}`, generation: `test-${from}`, hub: from, hubs: [{ id: from, level: 4 }],
    routes: [{ hub: from, dest: 'LHR', type: from === 'MAD' ? 'kestrel' : 'heron', price: 1, service: 'balanced', cabin: 0, age: 0, lossDays: 0 }], decisions: [] }));
  return s.rivals;
}
const noted = (airline, pattern) => airline.decisions.some((d) => pattern.test(d.text));
const requestsFrom = (from) => s.tenants.requests.filter((q) => q.from === from);
// One rival planning turn and the next morning's requests.
function planDay() {
  for (const x of s.rivals) x.next = s.day;
  stepRivals(s, () => 0.5);
  game.stepTenants();
}
function lease() {
  assert.equal(game.setTenantStands('LHR', 1), null);
  const q = request();
  assert.ok(q);
  assert.equal(game.acceptTenant(q.id), null);
  return s.tenants.leases[0];
}
const fillGates = () => { while (game.planesAt('LHR').length < game.planeCap(hub)) game.createPlane('kestrel', false, 'LHR'); };

test('daily income is stand rent, landing fees and shop income, at the fee level', () => {
  const fee = AIRCRAFT.heron.fee, op = AIRPORT_BY_ID.LHR.market.operating;
  const day = { flights: 6, pax: 500, grounded: false };
  const standard = tenantIncome(hub, 'heron', day);
  near(standard.rent, TENANT_RENT * fee * op);
  near(standard.landing, 3 * fee * op);
  near(standard.shops, 250 * AMENITY_INCOME[2] * 0.5);
  near(standard.total, standard.rent + standard.landing + standard.shops);
  hub.tenancy.fee = 'high';
  near(tenantIncome(hub, 'heron', day).landing, 3 * fee * op * 1.4);
  near(tenantIncome(hub, 'heron', day).rent, TENANT_RENT * fee * op * 1.4);
  hub.tenancy.fee = 'low';
  near(tenantIncome(hub, 'heron', day).landing, 3 * fee * op * 0.7);
  near(tenantIncome(hub, 'heron', day).rent, TENANT_RENT * fee * op * 0.7);
  hub.tenancy.fee = 'standard';
  const grounded = tenantIncome(hub, 'heron', { ...day, grounded: true });
  near(grounded.total, standard.rent);
});

test('a lease is paid once a day from the rival to the player: the charge in the route economics', () => {
  const l = lease(), rr = rv.routes[0];
  const economy = routeEconomy(s, rv, rr), expected = economy.tenant;
  assert.deepEqual(expected, tenantIncome(hub, 'heron', economy), 'one formula for both sides');
  assert.ok(expected.landing > 0 && expected.shops > 0);
  // The same day with the lease but nothing paid at the close, to compare the rival's books.
  const unpaid = structuredClone(s);
  stepRivals(unpaid, () => 0.5);
  const money = s.money, rev = s.today.rev;
  game.closeTenantDay();
  near(rr.tenantDay, expected.total);
  stepRivals(s, () => 0.5);
  assert.equal(rr.tenantDay, undefined, 'the rival is debited once');
  near(s.money - money, expected.total);
  near(s.today.rev - rev, expected.total);
  near(s.today.tenants, expected.total);
  near(l.yesterday.total, expected.total);
  near(l.earned, expected.total);
  assert.ok(Math.abs(unpaid.rivals[0].cash - rv.cash - expected.total) <= 1, 'rival cash pays exactly the player income (whole-dollar books)');
  near(unpaid.rivals[0].routes[0].profit - rr.profit, expected.total);
  near(rr.cost - unpaid.rivals[0].routes[0].cost, expected.total);
});

test('a tenant route gets the terminal demand bonus and a shorter turnaround, and pays inside its cost', () => {
  const rr = rv.routes[0];
  const free = routeEconomy(s, rv, rr), quoted = routeEconomy(s, rv, rr, { tenant: true });
  assert.equal(free.tenant, null);
  lease();
  const leased = routeEconomy(s, rv, rr);
  assert.deepEqual(leased, quoted, 'a quoted stand is the lease');
  const demand = (e) => Object.values(e.segments).reduce((n, v) => n + v, 0);
  // Terminal level 4 at London: +45% demand before competition, and a 55-minute average turnaround.
  assert.ok(demand(leased) > demand(free) * 1.3, `${demand(leased)} vs ${demand(free)}`);
  assert.ok(leased.flights > free.flights && leased.pax > free.pax);
  assert.equal(tenantTurnaround(AIRCRAFT.heron), 55);
  assert.equal(tenantTurnaround(AIRCRAFT.sparrow), 35, 'never below 30 at your end');
  // Fuel and handling per flight are unchanged; the stand charge is the rest of the cost.
  const upkeep = AIRCRAFT.heron.price * 0.008;
  near(Math.round((leased.cost - leased.tenant.total - upkeep) / leased.flights), Math.round((free.cost - upkeep) / free.flights));
  // Grounded, only the rent remains.
  s.events = [{ type: 'storm', airport: 'LHR', start: 0, days: 2 }];
  const grounded = routeEconomy(s, rv, rr);
  near(grounded.tenant.total, grounded.tenant.rent);
  assert.ok(Math.abs(grounded.cost - routeEconomy(s, rv, rr, { tenant: false }).cost - grounded.tenant.rent) <= 1);
});

test('a tenant presses harder on your overlapping route', () => {
  const free = competition(s, 'LHR', 'CDG', 1).share;
  lease();
  assert.ok(competition(s, 'LHR', 'CDG', 1).share < free);
});

test('rivals ask for a stand when the lease beats flying in free, and note why', () => {
  const [ist] = rivalsInto(['IST']);
  game.setTenantStands('LHR', 3);
  // With a basic terminal there is no demand bonus, and a quicker turnaround alone doesn't pay the rent.
  hub.levels.terminal = 1;
  assert.ok(standGain(s, ist, ist.routes[0]) < 0);
  planDay();
  assert.equal(requestsFrom('IST').length, 0);
  hub.levels.terminal = 4;
  planDay();
  const [q] = requestsFrom('IST');
  assert.deepEqual([q.name, q.days, q.expires], ['Airline IST', 30, s.day + 3]);
  assert.ok(noted(ist, /Asked for a stand at LHR for 30 days on IST–LHR; expects \$[\d,]+ a day more/));
  assert.equal(ist.commercialStats.stands, 1);
  // Unanswered, it waits before asking again.
  s.day += 3; game.stepTenants();
  assert.equal(requestsFrom('IST').length, 0);
  planDay();
  assert.equal(requestsFrom('IST').length, 0, 'still waiting after an unanswered request');
  s.day += 14; planDay();
  assert.equal(requestsFrom('IST').length, 1);
});

test('a stand that pays only during an event is wanted for 14 days, a steady one for 30', () => {
  const [vie] = rivalsInto(['VIE']), rr = vie.routes[0];
  game.setTenantStands('LHR', 1);
  hub.levels.terminal = 2;
  assert.equal(standTerm(s, vie, rr), null, 'not worth it in a normal week');
  s.events = [{ type: 'festival', airport: 'LHR', mult: 1.6, start: s.day, days: 10 }];
  assert.equal(standTerm(s, vie, rr).days, 14);
  hub.levels.terminal = 4;
  assert.equal(standTerm(s, vie, rr).days, 30);
});

test('an event gain is weighed over the whole 14-day term, from a lease’s end for a renewal', () => {
  const [vie] = rivalsInto(['VIE']), rr = vie.routes[0];
  game.setTenantStands('LHR', 1);
  hub.levels.terminal = 2;
  // The last day of a short festival pays today, but not over the 13 days after it.
  s.day = 2; s.events = [{ type: 'festival', airport: 'LHR', mult: 2.2, start: 0, days: 3 }];
  assert.ok(standGain(s, vie, rr, false) >= TENANT_MIN_GAIN, 'today alone would pay');
  assert.equal(standTerm(s, vie, rr), null);
  // A long festival pays for a term starting now, not for a renewal that starts after it ends.
  s.events = [{ type: 'festival', airport: 'LHR', mult: 1.6, start: 0, days: 10 }];
  assert.equal(standTerm(s, vie, rr).days, 14);
  assert.equal(standTerm(s, vie, rr, 10), null);
  // So a lease ending with the festival is given up rather than renewed.
  rv = vie; s.tenants.leases = []; hub.tenancy.auto = true;
  request(14);
  const lease = s.tenants.leases[0];
  lease.end = 10; s.day = 8;
  planDay();
  assert.equal(s.tenants.requests.length, 0);
  assert.equal(lease.end, 10);
  assert.ok(noted(vie, /Will give up its stand at LHR/));
});

test('high fees get fewer takers than low fees', () => {
  const froms = ['CDG', 'FRA', 'AMS', 'MAD', 'VIE', 'IST', 'FCO', 'ZRH', 'BRU', 'CPH'];
  hub.levels.gates = 5;
  const takers = {};
  for (const fee of ['low', 'standard', 'high']) {
    rivalsInto(froms);
    s.tenants.requests = [];
    game.setTenantStands('LHR', 10);
    game.setTenantFee('LHR', fee);
    planDay();
    takers[fee] = s.tenants.requests.length;
  }
  assert.ok(takers.low > takers.standard && takers.standard > takers.high, JSON.stringify(takers));
  assert.ok(takers.low - takers.high >= 3, JSON.stringify(takers));
});

test('a rival renews a stand that still pays, and gives up one that does not', () => {
  game.setTenantAuto('LHR', true);
  rivalsInto(['MAD']);
  rv = s.rivals[0];
  game.setTenantStands('LHR', 1);
  const l = s.tenants.leases[0] || (request(30), s.tenants.leases[0]);
  assert.ok(l);
  s.day = l.end - 3; planDay();
  assert.equal(s.tenants.leases[0], l, 'renewed in place');
  assert.equal(l.end, l.start + 60);
  assert.ok(noted(rv, /Asked to renew its stand at LHR for 30 days/));
  // At high fees and a plain terminal the stand no longer pays.
  game.setTenantFee('LHR', 'high'); hub.levels.terminal = 1;
  s.day = l.end - 3; planDay();
  assert.equal(l.end, l.start + 60);
  assert.ok(noted(rv, /Will give up its stand at LHR/));
  s.day = l.end; game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
});

test('a renewal waits for your answer and keeps the stand it already holds', () => {
  rivalsInto(['MAD']);
  rv = s.rivals[0];
  const l = lease();
  assert.equal(game.openStands('LHR'), 0);
  s.day = l.end - 2; planDay();
  const q = s.tenants.requests[0];
  assert.equal(q.renew, l.id);
  assert.equal(game.whyNotAcceptTenant(q.id), null, 'no free stand is needed');
  assert.equal(game.acceptTenant(q.id), null);
  assert.equal(s.tenants.leases.length, 1);
  assert.equal(l.end, l.start + 14 + 30);
});

test('an unanswered renewal becomes an ordinary request when the lease ends', () => {
  rivalsInto(['MAD']);
  rv = s.rivals[0];
  const l = lease();
  s.day = l.end - 1; planDay();
  assert.ok(s.tenants.requests[0].renew);
  s.day = l.end; game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(s.tenants.requests[0].renew, undefined);
  assert.equal(game.openStands('LHR'), 0);
  assert.equal(game.acceptTenant(s.tenants.requests[0].id), null);
  assert.equal(s.tenants.leases.length, 1);
});

test('rivals without a lease keep flying in for free', () => {
  const money = s.money;
  stepRivals(s, () => 0.5);
  assert.equal(s.money, money);
  assert.equal(s.today.tenants, 0);
});

test('a let stand is a gate the player cannot use; an offered empty stand is not', () => {
  assert.equal(game.standCap(hub), 7);
  assert.equal(game.setTenantStands('LHR', 2), null);
  assert.equal(game.planeCap(hub), 7);
  assert.equal(game.whyNotBuy('kestrel'), null);
  const q = request();
  assert.equal(game.acceptTenant(q.id), null);
  assert.equal(game.letStands('LHR'), 1);
  assert.equal(game.planeCap(hub), 6);
  fillGates();
  assert.equal(game.planesAt('LHR').length, 6);
  assert.match(game.whyNotBuy('kestrel'), /No free gates/);
  assert.match(game.leaseQuote('kestrel', 'LHR', 14).why, /No free gate/);
});

test('offered stands are limited by free gates and by stands already let', () => {
  assert.match(game.setTenantStands('LHR', 6), /Only 5 gates are free/);
  assert.equal(game.setTenantStands('LHR', 5), null);
  assert.match(game.setTenantStands('LHR', -1), /Choose/);
  assert.equal(game.setTenantStands('LHR', 1), null);
  const q = request();
  assert.equal(game.acceptTenant(q.id), null);
  assert.match(game.setTenantStands('LHR', 0), /1 stand is let/);
  assert.equal(game.setTenantStands('LHR', 1), null);
});

test('lowering stands withdraws requests that no longer have a stand', () => {
  game.setTenantStands('LHR', 1);
  assert.ok(request());
  assert.equal(game.setTenantStands('LHR', 0), null);
  assert.equal(s.tenants.requests.length, 0);
});

test('requests come only from rivals flying in, one at a time per airline, and only for open stands', () => {
  request();
  assert.equal(s.tenants.requests.length, 0, 'no stands offered');
  game.setTenantStands('LHR', 2);
  request(); request();
  assert.equal(s.tenants.requests.length, 1, 'one request per airline');
  const q = s.tenants.requests[0];
  assert.deepEqual([q.hub, q.from, q.type, q.rivalId, q.days, q.expires], ['LHR', 'CDG', 'heron', rv.id, 14, s.day + 3]);
  assert.equal(rv.routes[0].standWish, undefined, 'a wish is used once');
  rv.routes[0].dest = 'MAD';
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0, 'the route no longer comes here');
  rv.routes[0].dest = 'LHR';
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0, 'no request without a decision');
});

test('a request expires after three days, with the reason when own aircraft fill the gates', () => {
  game.setTenantStands('LHR', 1);
  request();
  s.day += 2; game.stepTenants();
  assert.equal(s.tenants.requests.length, 1);
  s.day += 1; game.stepTenants();
  assert.equal(s.tenants.requests.length, 0);
  assert.match(s.log[0].text, /expired$/);
  game.rand = realRand;
  rv.standAsked = undefined;
  const q = request();
  fillGates();
  assert.match(game.acceptTenant(q.id), /own aircraft/);
  assert.equal(s.tenants.leases.length, 0);
  s.day += 3; game.stepTenants();
  assert.match(s.log[0].text, /expired: your own aircraft fill every free gate/);
});

test('declining removes the request', () => {
  game.setTenantStands('LHR', 1);
  const q = request();
  game.declineTenant(q.id);
  assert.equal(s.tenants.requests.length, 0);
  assert.equal(s.tenants.leases.length, 0);
});

test('auto-accept takes a request at once, also during offline catch-up, and declines it when gates are full', () => {
  game.setTenantStands('LHR', 1);
  game.setTenantAuto('LHR', true);
  assert.equal(game.silent, true);
  request();
  assert.equal(s.tenants.requests.length, 0);
  assert.equal(s.tenants.leases.length, 1);
  assert.equal(s.tenants.leases[0].end, s.day + 14);
  s.tenants.leases = [];
  fillGates();
  request();
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(s.tenants.requests.length, 0);
  assert.match(s.log[0].text, /Declined Meridian Air’s request/);
});

test('switching auto-accept on answers open requests', () => {
  game.setTenantStands('LHR', 1);
  request();
  game.setTenantAuto('LHR', true);
  assert.equal(s.tenants.leases.length, 1);
});

test('a lease ends on its end date and the stand returns to the offered pool', () => {
  const l = lease();
  assert.equal(game.openStands('LHR'), 0);
  s.day = l.end - 1; game.stepTenants();
  assert.equal(s.tenants.leases.length, 1);
  s.day = l.end; game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(game.openStands('LHR'), 1);
  assert.equal(game.planeCap(hub), 7);
});

test('a lease ends when the rival closes that route', () => {
  lease();
  rv.routes = [];
  game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
  assert.match(s.log[0].text, /withdrew from CDG–LHR/);
});

test('a lease ends when the rival collapses, and does not pass to a new airline with the same id', () => {
  lease();
  removeRival(s, rv);
  game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
  assert.match(s.log[0].text, /closed down/);
  // A new airline in the same slot, flying the same route, starts with no lease.
  Object.assign(rv, { hub: 'CDG', hubs: [{ id: 'CDG', level: 4 }], generation: 'test-meridian', routes: [{ hub: 'CDG', dest: 'LHR', type: 'heron', price: 1, service: 'balanced', cabin: 0, age: 0, lossDays: 0 }] });
  game.acceptTenant(request().id);
  assert.equal(s.tenants.leases.length, 1);
  rv.generation = 'another-airline';
  game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
});

test('a collapsed tenant pays nothing', () => {
  lease();
  rv.generation = 'another-airline';
  const money = s.money;
  game.closeTenantDay();
  stepRivals(s, () => 0.5);
  assert.equal(s.money, money);
});

test('a lease ends when the player takes the rival over', () => {
  lease();
  Object.assign(rv, { str: 10, lossDays: 8, cash: 0, cost: 100e3 });
  assert.equal(game.takeover(rv.id), null);
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(game.letStands('LHR'), 0);
  assert.equal(game.openStands('LHR'), 1);
});

test('removing a concourse counts let stands as used gates', () => {
  hub.levels.gates = 2;
  hub.projects = [{ id: 1, kind: 'concourse', status: 'complete', stage: 3, paid: 0, worked: 0 }];
  assert.equal(game.standCap(hub), 6);
  game.setTenantStands('LHR', 1);
  game.acceptTenant(request().id);
  game.createPlane('kestrel', false, 'LHR');
  // 3 aircraft + 1 let stand need 4 gates; without the concourse there are 4.
  assert.equal(game.projectQuote('LHR', 1, 'remove').why, null);
  game.createPlane('kestrel', false, 'LHR');
  assert.match(game.projectQuote('LHR', 1, 'remove').why, /Move or sell 1 aircraft.*1 of its gates are let/);
});

test('playing through midnight closes the day with its airport income, before the bankruptcy check', () => {
  const l = lease();
  s.minute = 1440 - 10;
  // Cash that only the tenant's payment keeps above zero after the day's bills.
  const income = tenantIncome(hub, 'heron', routeEconomy(s, rv, rv.routes[0])).total;
  const bills = game.upkeepPerDay() + game.maintenancePerDay() + s.debt * 0.004;
  s.money = bills - income / 2; s.negDays = 0;
  const cash = rv.cash;
  game.tick(15);
  assert.equal(s.day, 1);
  assert.ok(l.yesterday.total > 0);
  near(s.yesterday.tenants, l.yesterday.total);
  assert.ok(s.yesterday.rev >= l.yesterday.total);
  assert.equal(s.today.tenants, 0);
  assert.ok(s.money > 0);
  assert.equal(s.negDays, 0);
  assert.ok(rv.cash < cash);
  assert.equal(s.tenants.leases.length, 1);
});

test('offered stands can be lowered one by one after own aircraft fill those gates', () => {
  assert.equal(game.setTenantStands('LHR', 5), null);
  while (game.planesAt('LHR').length < game.standCap(hub)) game.createPlane('kestrel', false, 'LHR');
  assert.match(game.setTenantStands('LHR', 6), /free of your own aircraft/);
  for (let n = 4; n >= 0; n--) assert.equal(game.setTenantStands('LHR', n), null);
  assert.equal(hub.tenancy.stands, 0);
});

// ---------- eviction, partner discount, goals and closures ----------

// An interline agreement with Meridian, active or not.
function partner(status = 'active') {
  s.partnerships.agreements = [{ id: 1, rivalId: rv.id, airlineKey: 'test-meridian', name: rv.name, status, terms: 'reciprocal', start: 0, end: 1e9 }];
}

test('ending a lease early pays the rival five days of rent, costs reputation and frees the stand', () => {
  const l = lease(), rent = tenantRent(s, l);
  near(rent, TENANT_RENT * AIRCRAFT.heron.fee * AIRPORT_BY_ID.LHR.market.operating);
  const q = game.evictQuote(l.id);
  assert.equal(q.why, null);
  near(q.cost, TENANT_EVICT_DAYS * rent);
  s.rep = 60;
  const money = s.money, cost = s.today.cost, cash = rv.cash;
  assert.equal(game.evictTenant(l.id), null);
  near(money - s.money, q.cost);
  near(s.today.cost - cost, q.cost);
  near(rv.cash - cash, q.cost);
  assert.equal(s.rep, 59);
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(game.openStands('LHR'), 1, 'the stand is back on offer at once');
  assert.match(s.log[0].text, /ended: you ended it early/);
  assert.equal(game.evictTenant(l.id), 'That lease has already ended');
});

test('eviction is refused without the cash, and changes nothing', () => {
  const l = lease();
  s.money = game.evictQuote(l.id).cost - 1; s.rep = 60;
  assert.equal(game.evictTenant(l.id), 'Not enough cash');
  assert.equal(s.tenants.leases.length, 1);
  assert.equal(s.rep, 60);
});

test('an evicted airline asks for no stand at that hub for 14 days', () => {
  hub.levels.terminal = 4;
  const l = lease();
  // A renewal it had already filed goes with the lease.
  rv.routes[0].standWish = { days: 30, renew: true };
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 1);
  assert.equal(game.evictTenant(l.id), null);
  assert.equal(s.tenants.requests.length, 0);
  // Neither its planning turn nor a wish left over from it turns into a request.
  planDay();
  assert.equal(s.tenants.requests.length, 0);
  request();
  assert.equal(s.tenants.requests.length, 0);
  s.day += TENANT_EVICT_BAR_DAYS - 1; planDay();
  assert.equal(s.tenants.requests.length, 0);
  s.day += 1; planDay();
  assert.equal(s.tenants.requests.length, 1, 'the bar has run out');
  assert.deepEqual(s.tenants.barred, []);
});

test('an evicted airline does not renew its other stand at that hub during the bar', () => {
  hub.levels.gates = 5; hub.levels.terminal = 4;
  game.setTenantStands('LHR', 3); game.setTenantAuto('LHR', true);
  rv.hubs.push({ id: 'AMS', level: 4 });
  rv.routes.push({ hub: 'AMS', dest: 'LHR', type: 'heron', price: 1, service: 'balanced', cabin: 0, age: 0, lossDays: 0 });
  for (const rr of rv.routes) { rr.standWish = { days: 14 }; game.stepTenants(); }
  assert.equal(s.tenants.leases.length, 2);
  const [evicted, kept] = s.tenants.leases;
  assert.equal(game.evictTenant(evicted.id), null);
  // The kept lease comes up for renewal while the bar runs: no renewal is planned or filed.
  s.day = kept.end - 1; planDay();
  assert.equal(s.tenants.requests.length, 0);
  assert.equal(kept.end, 14);
  rv.routes.find((r) => r.hub === kept.from).standWish = { days: 30, renew: true };
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0);
  assert.equal(kept.end, 14);
});

test('the bar is per hub and per airline', () => {
  const l = lease();
  game.evictTenant(l.id);
  const [ist] = rivalsInto(['IST']);
  hub.levels.terminal = 4; planDay();
  assert.equal(requestsFrom('IST').length, 1, 'another airline still asks');
  assert.equal(ist.name, 'Airline IST');
});

test('an interline partner pays 20% less stand rent, and the player is paid exactly that', () => {
  const day = { flights: 6, pax: 500, grounded: false };
  const full = tenantIncome(hub, 'heron', day), cut = tenantIncome(hub, 'heron', day, true);
  near(cut.rent, full.rent * (1 - TENANT_PARTNER_DISCOUNT));
  near(cut.discount, full.rent * TENANT_PARTNER_DISCOUNT);
  near(cut.landing, full.landing); near(cut.shops, full.shops);
  const l = lease(), rr = rv.routes[0];
  partner();
  const charge = routeEconomy(s, rv, rr).tenant;
  near(charge.rent, TENANT_RENT * AIRCRAFT.heron.fee * AIRPORT_BY_ID.LHR.market.operating * (1 - TENANT_PARTNER_DISCOUNT));
  assert.ok(charge.discount > 0);
  const money = s.money;
  game.closeTenantDay();
  near(s.money - money, charge.total);
  near(rr.tenantDay, charge.total);
  near(l.yesterday.discount, charge.discount);
  // Evicting a partner costs five days of the discounted rent.
  near(game.evictQuote(l.id).cost, TENANT_EVICT_DAYS * charge.rent);
  assert.equal(game.evictQuote(l.id).partner, true);
  // An ended agreement pays full rent again.
  partner('ended');
  near(routeEconomy(s, rv, rr).tenant.rent, full.rent);
});

test('a rival weighs the discounted rent, so a partner takes a stand an outsider would not', () => {
  const rr = rv.routes[0];
  hub.levels.terminal = 3;
  // Reserved partner seats change the route too; holding them fixed leaves only the discount.
  rr.partnerDay = { pax: 1 };
  partner('ended');
  const outsider = standGain(s, rv, rr);
  partner('active');
  const partnerGain = standGain(s, rv, rr), discount = routeEconomy(s, rv, rr, { tenant: true }).tenant.discount;
  near(partnerGain - outsider, discount);
  assert.ok(outsider < TENANT_MIN_GAIN && partnerGain >= TENANT_MIN_GAIN, `${outsider} / ${partnerGain}`);
  partner('ended');
  assert.equal(standTerm(s, rv, rr), null);
  partner('active');
  assert.equal(standTerm(s, rv, rr)?.days, 30);
});

test('a first tenant completes the goal, three airlines at once the achievement', () => {
  s.goalsDone = s.goalsDone.filter((id) => id !== 'tenant1');
  s.achDone = s.achDone.filter((id) => id !== 'landlord');
  const goal = GOALS.find((g) => g.id === 'tenant1');
  game.setTenantStands('LHR', 3);
  const money = s.money;
  game.acceptTenant(request().id);
  assert.ok(s.goalsDone.includes('tenant1'));
  near(s.money - money, goal.reward);
  assert.equal(s.tenants.hosted, 1);
  assert.ok(!s.achDone.includes('landlord'));
  // Two more airlines, each with its own stand.
  const [, fra, ams] = [rv, ...rivalsInto(['FRA', 'AMS']).map((x, i) => Object.assign(x, { id: 10 + i }))];
  s.rivals = [rv, fra, ams];
  for (const x of [fra, ams]) { x.routes[0].standWish = { days: 14 }; game.stepTenants(); game.acceptTenant(s.tenants.requests.at(-1).id); }
  assert.equal(s.tenants.leases.length, 3);
  assert.equal(s.tenants.peakAirlines, 3);
  assert.ok(s.achDone.includes('landlord'));
  // The record stays after the leases end.
  s.day += 30; game.stepTenants();
  assert.equal(s.tenants.leases.length, 0);
  assert.equal(s.tenants.peakAirlines, 3);
});

test('two stands held by one airline count as one airline', () => {
  hub.levels.gates = 5;
  game.setTenantStands('LHR', 3);
  game.acceptTenant(request().id);
  rv.routes.push({ hub: 'CDG', dest: 'LHR', type: 'kestrel', price: 1, service: 'balanced', cabin: 0, age: 0, lossDays: 0 });
  rv.hubs.push({ id: 'AMS', level: 4 });
  rv.routes[1].hub = 'AMS';
  rv.routes[1].standWish = { days: 14 };
  game.stepTenants();
  assert.equal(game.acceptTenant(s.tenants.requests.at(-1).id), null);
  assert.equal(s.tenants.leases.length, 2);
  assert.equal(s.tenants.peakAirlines, 1);
});

test('a tenant pays only stand rent while a storm or strike closes the hub, and the panel says why', () => {
  const l = lease(), rr = rv.routes[0];
  s.events = [{ id: 1, type: 'storm', airport: 'LHR', start: 0, days: 1 }];
  const charge = routeEconomy(s, rv, rr).tenant;
  assert.equal(charge.landing, 0); assert.equal(charge.shops, 0);
  near(charge.total, tenantRent(s, l));
  assert.match(tenantClosure(s, l).text, /LHR is closed by a storm.*only stand rent is due today/);
  game.closeTenantDay();
  near(l.yesterday.total, charge.rent);
  assert.deepEqual(l.yesterday.closed, { airport: 'LHR', type: 'storm' });
  // The next day the airport is open again; the panel explains yesterday's drop.
  s.day = 1;
  assert.match(tenantClosure(s, l).text, /LHR was closed by a storm.*only stand rent was paid yesterday/);
  game.closeTenantDay();
  assert.equal(l.yesterday.closed, undefined);
  assert.equal(tenantClosure(s, l), null);
  // A strike shuts it the same way until it is settled.
  s.events = [{ id: 2, type: 'strike', airport: 'LHR', start: 1, days: 2 }];
  assert.match(tenantClosure(s, l).text, /ground crew strike/);
  assert.equal(routeEconomy(s, rv, rr).tenant.landing, 0);
  s.events[0].settled = true;
  assert.equal(tenantClosure(s, l), null);
  assert.ok(routeEconomy(s, rv, rr).tenant.landing > 0);
});

test('an old save without the new tenant fields loads with defaults', () => {
  const l = lease();
  game.evictTenant(l.id);
  s.day += TENANT_EVICT_BAR_DAYS;
  hub.levels.terminal = 4; planDay();
  assert.equal(game.acceptTenant(s.tenants.requests.at(-1).id), null);
  const old = JSON.parse(JSON.stringify(s));
  delete old.tenants.barred; delete old.tenants.hosted; delete old.tenants.peakAirlines;
  for (const x of old.tenants.leases) { delete x.yesterday; }
  assert.equal(game.hydrate(old), true);
  const t = game.state;
  assert.deepEqual(t.tenants.barred, []);
  assert.equal(t.tenants.hosted, 1, 'counts the leases it already has');
  assert.equal(t.tenants.peakAirlines, 1);
  assert.equal(tenantClosure(t, t.tenants.leases[0]), null);
  t.goalsDone = t.goalsDone.filter((id) => id !== 'tenant1');
  game.checkGoals();
  assert.ok(t.goalsDone.includes('tenant1'));
  // And it keeps playing through a day.
  for (let i = 0; i < 300; i++) game.tick(5);
  assert.ok(t.day >= 1);
});
