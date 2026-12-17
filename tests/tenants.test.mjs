// Rival airlines renting stands at your hubs. Run with: npm test
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT, AMENITY_INCOME, GOALS, ACHIEVEMENTS } from '../src/data/catalog.js';
import { AIRPORT_BY_ID } from '../src/data/airports.js';
import { routeEconomy, stepRivals, removeRival } from '../src/rivals.js';
import { tenantIncome } from '../src/tenants.js';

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

// A request from Meridian, made the way the daily rule makes it.
function request() {
  game.rand = () => 0;
  game.stepTenants();
  game.rand = realRand;
  return s.tenants.requests.at(-1);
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
  near(standard.rent, 4 * fee * op);
  near(standard.landing, 3 * fee * op);
  near(standard.shops, 250 * AMENITY_INCOME[2] * 0.5);
  near(standard.total, standard.rent + standard.landing + standard.shops);
  hub.tenancy.fee = 'high';
  near(tenantIncome(hub, 'heron', day).landing, 3 * fee * op * 1.4);
  hub.tenancy.fee = 'low';
  near(tenantIncome(hub, 'heron', day).landing, 3 * fee * op * 0.7);
  const grounded = tenantIncome(hub, 'heron', { ...day, grounded: true });
  near(grounded.total, standard.rent);
});

test('a lease is paid once a day from the rival to the player, using the rival route economics', () => {
  const l = lease(), rr = rv.routes[0];
  const expected = tenantIncome(hub, 'heron', routeEconomy(s, rv, rr));
  assert.ok(expected.landing > 0 && expected.shops > 0);
  // The same day without the lease, to compare the rival's books.
  const free = structuredClone(s); free.tenants.leases = [];
  stepRivals(free, () => 0.5);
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
  assert.ok(Math.abs(free.rivals[0].cash - rv.cash - expected.total) <= 1, 'rival cash pays the lease (whole-dollar books)');
  near(free.rivals[0].routes[0].profit - rr.profit, expected.total);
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
  game.rand = () => 0;
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0, 'no stands offered');
  game.setTenantStands('LHR', 2);
  game.stepTenants(); game.stepTenants();
  assert.equal(s.tenants.requests.length, 1, 'one request per airline');
  const q = s.tenants.requests[0];
  assert.deepEqual([q.hub, q.from, q.type, q.rivalId, q.days, q.expires], ['LHR', 'CDG', 'heron', rv.id, 14, s.day + 3]);
  rv.routes[0].dest = 'MAD';
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0, 'the route no longer comes here');
  game.rand = () => 0.99;
  rv.routes[0].dest = 'LHR';
  game.stepTenants();
  assert.equal(s.tenants.requests.length, 0, 'chance failed');
});

test('a request expires after three days, with the reason when own aircraft fill the gates', () => {
  game.setTenantStands('LHR', 1);
  request();
  s.day += 2; game.stepTenants();
  assert.equal(s.tenants.requests.length, 1);
  s.day += 1; game.rand = () => 0.99; game.stepTenants();
  assert.equal(s.tenants.requests.length, 0);
  assert.match(s.log[0].text, /expired$/);
  game.rand = realRand;
  const q = request();
  fillGates();
  assert.match(game.acceptTenant(q.id), /own aircraft/);
  assert.equal(s.tenants.leases.length, 0);
  s.day += 3; game.rand = () => 0.99; game.stepTenants();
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
  game.rand = () => 0.99;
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
  game.rand = () => 0;
  game.stepTenants();
  game.acceptTenant(s.tenants.requests[0].id);
  assert.equal(s.tenants.leases.length, 1);
  rv.generation = 'another-airline';
  game.rand = () => 0.99;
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
  game.rand = () => 0.99;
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
