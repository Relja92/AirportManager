// Exporting and importing the save file. Run with: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = {};
globalThis.localStorage = {
  getItem: (k) => store[k] ?? null,
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};

const { game, saveFileName } = await import('../src/game.js');
const SAVE_KEY = 'airport-manager-save-v2';

beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; game.silent = false; });

// A small London airline with one route and one aircraft.
function airline() {
  game.newGame('LHR', 'free', 'normal');
  const s = game.state;
  s.rng = 12345;
  s.money = 50e6;
  s.events = []; s.eventsUntil = 1e9;
  for (const k of ['runway', 'runway', 'terminal', 'gates', 'gates']) game.upgrade(k);
  assert.equal(game.openRoute('CDG'), null);
  assert.equal(game.buyPlane('kestrel'), null);
  assert.equal(s.routes.length, 1); assert.equal(s.planes.length, 1);
  s.company.name = 'Thames Air';
  s.money = 12_345_678;
  game.save();
  return s;
}
const routesOf = (s) => s.routes.map((r) => [r.id, r.hub, r.dest]);
const planesOf = (s) => s.planes.map((p) => [p.id, p.type, p.hub, p.route]);

test('the file name uses the local date', () => {
  assert.equal(saveFileName(new Date(2026, 11, 4, 23, 59)), 'airport-manager-save-2026-12-04.json');
  assert.equal(saveFileName(new Date(2027, 0, 9)), 'airport-manager-save-2027-01-09.json');
});

test('export then import into a new game restores the company, cash, planes and routes', () => {
  const s = airline();
  const before = { company: s.company.name, color: s.company.color, money: s.money, routes: routesOf(s), planes: planesOf(s), hubs: s.hubs.map((h) => h.id) };
  const out = game.exportSave(new Date(2026, 11, 4));
  assert.equal(out.filename, 'airport-manager-save-2026-12-04.json');

  const check = game.checkSave(out.text);
  assert.equal(check.ok, true);
  assert.deepEqual(check.summary, { company: 'Thames Air', money: before.money, day: s.day, routes: 1, planes: 1 });

  game.newGame('JFK', 'free', 'hard');
  assert.equal(game.state.company.name === 'Thames Air', false);
  const res = game.importSave(out.text);
  assert.equal(res.ok, true);
  const t = game.state;
  assert.equal(t.company.name, before.company);
  assert.equal(t.company.color, before.color);
  assert.equal(t.money, before.money);
  assert.deepEqual(t.hubs.map((h) => h.id), before.hubs);
  assert.deepEqual(routesOf(t), before.routes);
  assert.deepEqual(planesOf(t), before.planes);

  // The import replaced the stored game too.
  game.state = null;
  assert.equal(game.load(), true);
  assert.equal(game.state.company.name, before.company);
  assert.equal(game.state.money, before.money);
  assert.deepEqual(routesOf(game.state), before.routes);
  // And it keeps running.
  for (let i = 0; i < 288 * 2; i++) game.tick(5);
  assert.ok(game.state.day >= 2);
});

test('a save from before stands could be let to other airlines loads with the defaults', () => {
  const s = airline();
  const raw = JSON.parse(JSON.stringify(s));
  delete raw.tenants; delete raw.today.tenants;
  for (const h of raw.hubs) delete h.tenancy;
  store[SAVE_KEY] = JSON.stringify(raw);
  game.state = null;
  assert.equal(game.load(), true);
  const t = game.state;
  assert.deepEqual(t.tenants, { leases: [], requests: [], nextId: 1, barred: [], hosted: 0, peakAirlines: 0 });
  assert.deepEqual(t.hubs[0].tenancy, { stands: 0, fee: 'standard', auto: false });
  assert.equal(t.today.tenants, 0);
  assert.equal(game.planeCap(t.hubs[0]), game.standCap(t.hubs[0]));
  for (let i = 0; i < 288 * 2; i++) game.tick(5);
  assert.ok(t.day >= 2);
});

test('invalid JSON, or JSON that is not a save, is refused and the current game stays untouched', () => {
  const s = airline();
  const snapshot = JSON.stringify(s);
  const stored = store[SAVE_KEY];
  const bad = [
    '', 'not json{', '42', 'null', '"a save"', '[]', '{"hello":1}', '{"v":3,"hubs":[{"id":"LHR"}],"routes":[],"planes":[],"money":1}',
    JSON.stringify({ v: 2, hubs: [], routes: [], planes: [], money: 1 }),
    JSON.stringify({ v: 2, hubs: [{ id: 'XXX' }], routes: [], planes: [], money: 1 }),
    JSON.stringify({ v: 2, hubs: [{ id: 'LHR' }], routes: 'nope', planes: [], money: 1 }),
    JSON.stringify({ v: 2, hubs: [{ id: 'LHR' }], routes: [], planes: [], money: 'lots' }),
    JSON.stringify({ v: 1, home: 'ZZZ', routes: [], planes: [], money: 1 }),
    // Passes the shape check but breaks while loading: must still change nothing.
    JSON.stringify({ v: 2, hubs: [{ id: 'LHR' }], routes: [], planes: [], money: 1 }),
  ];
  for (const text of bad) {
    const res = game.importSave(text);
    assert.equal(res.ok, false, `refused: ${text.slice(0, 40)}`);
    assert.ok(typeof res.error === 'string' && res.error.length > 10, 'has a clear message');
    assert.equal(game.state, s, 'same game object');
    assert.equal(JSON.stringify(game.state), snapshot, 'game unchanged');
    assert.equal(store[SAVE_KEY], stored, 'stored save unchanged');
  }
  // A failure late in loading, after the new state was already swapped in, is rolled back too.
  const good = JSON.stringify({ ...JSON.parse(snapshot), money: 1 });
  const migrateCompany = game.migrateCompany;
  game.migrateCompany = () => { throw new Error('boom'); };
  try { assert.equal(game.importSave(good).ok, false); } finally { game.migrateCompany = migrateCompany; }
  assert.equal(game.state, s);
  assert.equal(JSON.stringify(game.state), snapshot);
  assert.equal(store[SAVE_KEY], stored);

  assert.match(game.importSave('not json{').error, /JSON/);
  assert.match(game.importSave('{"hello":1}').error, /isn’t an Airport Manager save/);
});

test('a v1 save imports through migrate()', () => {
  // Turn a real game back into the first save format: one airport, its levels at the top level.
  const s = airline();
  const routes = s.routes.map(({ hub, cabin, ...r }) => r);
  const planes = s.planes.map(({ hub, age, profit, flights, biz, ...p }) => p);
  const v1 = { v: 1, home: 'LHR', levels: { ...s.hubs[0].levels }, money: 777_000, minute: s.minute, day: 3, speed: 1,
    routes, planes, nextId: s.nextId, today: { rev: 0, cost: 0 }, yesterday: null, history: [], totalPax: 10, flights: 2, bestDay: 0, goalsDone: [] };
  const text = JSON.stringify(v1);

  game.newGame('JFK', 'free', 'normal');
  const check = game.checkSave(text);
  assert.equal(check.ok, true);
  assert.equal(check.version, 1);
  assert.equal(check.summary.company, 'London Air');

  const migrate = game.migrate;
  let calls = 0;
  game.migrate = function (old) { calls++; return migrate.call(this, old); };
  try {
    const res = game.importSave(text);
    assert.equal(res.ok, true);
  } finally { game.migrate = migrate; }
  assert.equal(calls, 1);

  const t = game.state;
  assert.equal(t.v, 2);
  assert.deepEqual(t.hubs.map((h) => h.id), ['LHR']);
  assert.equal(t.money, 777_000);
  assert.equal(t.routes.length, 1);
  assert.ok(t.routes.every((r) => r.hub === 'LHR' && r.dest === 'CDG'));
  assert.ok(t.planes.length === 1 && t.planes.every((p) => p.hub === 'LHR'));
  assert.ok(t.company && t.rivals.length > 0);
  assert.equal(JSON.parse(store[SAVE_KEY]).v, 2);
});
