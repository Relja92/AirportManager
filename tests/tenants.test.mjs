// Rival airlines renting stands at your hubs. Run with: npm test
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT, AMENITY_INCOME, GOALS, ACHIEVEMENTS } from '../src/data/catalog.js';
import { AIRPORT_BY_ID } from '../src/data/airports.js';
import { routeEconomy, stepRivals, removeRival, competition, standGain, standTerm } from '../src/rivals.js';
import { tenantIncome, TENANT_RENT, TENANT_MIN_GAIN, tenantTurnaround } from '../src/tenants.js';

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
