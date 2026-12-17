// What the interface shows about airport tenants: income per hub, overlaps, rivals' stands and attention items.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GOALS, ACHIEVEMENTS } from '../src/data/catalog.js';
import { routeEconomy } from '../src/rivals.js';
import { tenantIncome, tenantEstimate, tenantOverlaps, tenantIncomeByHub, rivalStands } from '../src/tenants.js';
import { operationsAttention, tenantAttention, resolveAlertTarget, alertTargetLabel } from '../src/operationsAttention.js';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const { game } = await import('../src/game.js');

const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} != ${y}`);
const realRand = game.rand;
let s, rv, hub, mad;

// London with level-3 gates and two aircraft on London–Madrid; Meridian flies Paris–London.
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
  mad = game.addRoute('LHR', 'MAD');
  for (let i = 0; i < 2; i++) game.assign(game.createPlane('kestrel', false, 'LHR').id, mad.id, true);
  game._rev++;
});
afterEach(() => { game.rand = realRand; game.silent = false; });

function request() {
  assert.equal(game.setTenantStands('LHR', 1), null);
  // The stand Meridian's planning turn decided it wants, filed the next morning.
  rv.routes[0].standWish = { days: 14 };
  game.stepTenants();
  return s.tenants.requests.at(-1);
}
function lease() {
  const q = request();
  assert.equal(game.acceptTenant(q.id), null);
  return s.tenants.leases[0];
}

test('a request is quoted at what its route would pay today with the stand', () => {
  const q = request();
  const expected = tenantIncome(hub, 'heron', routeEconomy(s, rv, rv.routes[0], { tenant: true }));
  const est = tenantEstimate(s, q);
  near(est.total, expected.total);
  near(est.rent + est.landing + est.shops, est.total);
  rv.routes = [];
  assert.equal(tenantEstimate(s, q), null, 'no quote once the route is gone');
});

test('overlapping routes: the same route first, nearby markets next, distant ones left out', () => {
  const cdg = game.addRoute('LHR', 'CDG'), jfk = game.addRoute('LHR', 'JFK');
  const list = tenantOverlaps(s, request());
  assert.equal(list[0].route, cdg);
  assert.equal(list[0].overlap, 1);
  assert.ok(list.some((o) => o.route === mad && o.overlap > 0 && o.overlap < 1));
  assert.ok(!list.some((o) => o.route === jfk));
});

test('airport income per hub: yesterday from the closed ledger, today as an estimate', () => {
  assert.deepEqual(tenantIncomeByHub(s, 'yesterday'), []);
  const l = lease();
  const today = tenantIncomeByHub(s, 'today');
  assert.equal(today.length, 1);
  assert.equal(today[0].hub, 'LHR');
  near(today[0].total, tenantEstimate(s, l).total);
  game.endOfDay();
  const yesterday = tenantIncomeByHub(s, 'yesterday');
  assert.equal(yesterday.length, 1);
  near(yesterday[0].total, s.yesterday.tenants);
  near(yesterday[0].rent, l.yesterday.rent);
  near(yesterday[0].landing, l.yesterday.landing);
  near(yesterday[0].shops, l.yesterday.shops);
  assert.equal(s.today.tenantHubs, undefined, 'the new day starts with an empty breakdown');
  // A save from before the per-hub ledger falls back to what each lease paid.
  delete s.yesterday.tenantHubs;
  near(tenantIncomeByHub(s, 'yesterday')[0].total, l.yesterday.total);
});

test('the rivals page lists where a rival rents, days left and yesterday’s payment', () => {
  assert.deepEqual(rivalStands(s, rv), []);
  const l = lease();
  let [x] = rivalStands(s, rv);
  assert.equal(x.hub, 'LHR');
  assert.equal(x.daysLeft, l.days);
  assert.equal(x.yesterday, null);
  game.endOfDay(); s.day++;
  [x] = rivalStands(s, rv);
  assert.equal(x.daysLeft, l.days - 1);
  near(x.yesterday, l.yesterday.total);
  // A new airline under the same id is not the tenant.
  rv.generation = 'someone-else';
  assert.deepEqual(rivalStands(s, rv), []);
});

test('a request about to expire and a lease about to end show in the attention list, linking to the hub', () => {
  const q = request();
  assert.equal(tenantAttention(s).length, 0, 'three days to answer is not urgent yet');
  s.day = q.expires - 1;
  let alerts = operationsAttention(game).alerts.filter((a) => a.categories.includes('tenants'));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].detail, /expires tomorrow/);
  assert.deepEqual(alerts[0].target, { kind: 'hub', id: 'LHR' });
  assert.deepEqual(resolveAlertTarget(game, alerts[0]), { kind: 'hub', id: 'LHR' });
  assert.equal(alertTargetLabel(alerts[0].target), 'Review stands');
  assert.equal(operationsAttention(game).groups.find((g) => g.id === 'tenants').count, 1);
  assert.equal(tenantAttention(s, 'CDG').length, 0, 'scoped to the hub');

  assert.equal(game.acceptTenant(q.id), null);
  const l = s.tenants.leases[0];
  assert.equal(tenantAttention(s).length, 0);
  s.day = l.end - 3;
  assert.equal(tenantAttention(s).length, 0);
  s.day = l.end - 2;
  alerts = tenantAttention(s);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /lease ends in 2 days/);
});

test('tenant news carries a link to the hub', () => {
  request();
  assert.match(s.log[0].text, /asks to rent a stand at LHR/);
  assert.deepEqual(s.log[0].target, { kind: 'hub', id: 'LHR' });
  assert.deepEqual(resolveAlertTarget(game, s.log[0]), { kind: 'hub', id: 'LHR' });
  assert.equal(resolveAlertTarget(game, { target: { kind: 'hub', id: 'JFK' } }), null, 'not one of your hubs');
});

test('a full hub says when let stands are part of the reason', () => {
  lease();
  while (game.planesAt('LHR').length < game.planeCap(hub)) game.createPlane('kestrel', false, 'LHR');
  assert.match(game.whyNotBuy('kestrel'), /No free gates \(1 let to other airlines\)/);
});
