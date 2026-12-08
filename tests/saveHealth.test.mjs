// Failing saves and saves that can't be opened. Run with: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// A fake storage that can be told to refuse writes, like a full or blocked localStorage.
const store = {};
let refuseWrites = false;
let writes = 0;
globalThis.localStorage = {
  getItem: (k) => store[k] ?? null,
  setItem: (k, v) => {
    writes++;
    if (refuseWrites) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    store[k] = String(v);
  },
  removeItem: (k) => { delete store[k]; },
};

const { game, BACKUP_KEY, backupFileName } = await import('../src/game.js');
const SAVE_KEY = 'airport-manager-save-v2';
const OLD_SAVE_KEY = 'airport-manager-save-v1';

const statusEvents = [];
game.on('save-status', (e) => statusEvents.push(e.failed));

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  refuseWrites = false; writes = 0;
  game.silent = false; game.state = null; game.unreadableSave = null;
  game.setSaveFailed(false);
  statusEvents.length = 0;
});

test('a save that fails flags it once, and the flag clears when saving works again', () => {
  game.newGame('LHR', 'free', 'normal');
  assert.equal(game.saveFailed, false);
  assert.deepEqual(statusEvents, []);

  refuseWrites = true;
  assert.equal(game.save(), false);
  assert.equal(game.saveFailed, true);
  // The 15-second autosave keeps trying; only the first failure is announced.
  for (let i = 0; i < 5; i++) assert.equal(game.save(), false);
  assert.ok(writes >= 6, 'it keeps trying');
  assert.deepEqual(statusEvents, [true]);

  refuseWrites = false;
  assert.equal(game.save(), true);
  assert.equal(game.saveFailed, false);
  assert.deepEqual(statusEvents, [true, false]);
  assert.equal(JSON.parse(store[SAVE_KEY]).hubs[0].id, 'LHR');
  game.save();
  assert.deepEqual(statusEvents, [true, false], 'no announcement while saving keeps working');

  // A second run of failures is announced again.
  refuseWrites = true;
  game.save(); game.save();
  assert.deepEqual(statusEvents, [true, false, true]);
});

test('saves from the game loop and actions report failure through the same flag', () => {
  refuseWrites = true;
  game.newGame('JFK', 'free', 'normal'); // newGame saves straight away
  assert.equal(game.saveFailed, true);
  assert.deepEqual(statusEvents, [true]);
  for (let i = 0; i < 288; i++) game.tick(5); // a day closes and saves
  assert.equal(game.saveFailed, true);
  assert.deepEqual(statusEvents, [true]);
  // Export still works, so the player can keep their progress.
  const out = game.exportSave();
  assert.equal(JSON.parse(out.text).hubs[0].id, 'JFK');
  refuseWrites = false;
  for (let i = 0; i < 288; i++) game.tick(5);
  assert.equal(game.saveFailed, false);
  assert.deepEqual(statusEvents, [true, false]);
});

for (const [name, raw] of [
  ['corrupt JSON', '{"v":2,"hubs":[{"id":"LHR"'],
  ['JSON that fails to hydrate', JSON.stringify({ v: 2, hubs: [{ id: 'LHR' }], routes: [], planes: [], money: 1 })],
]) {
  test(`a save with ${name} is backed up, survives a new game and can be downloaded`, () => {
    store[SAVE_KEY] = raw;
    assert.equal(game.load(), false);
    assert.equal(game.state, null, 'no half-loaded game is left behind');
    assert.equal(store[BACKUP_KEY], raw);

    // Starting over overwrites the save key but not the backup.
    game.newGame('CDG', 'free', 'normal');
    assert.equal(JSON.parse(store[SAVE_KEY]).hubs[0].id, 'CDG');
    assert.equal(store[BACKUP_KEY], raw);
    game.reset();
    assert.equal(store[BACKUP_KEY], raw, 'reset keeps the backup too');

    const out = game.saveBackup(new Date(2026, 11, 8));
    assert.equal(out.filename, 'airport-manager-save-backup-2026-12-08.json');
    assert.equal(out.text, raw);

    // Loading again after a new game does not touch the backup.
    game.newGame('CDG', 'free', 'normal');
    assert.equal(game.load(), true);
    assert.equal(store[BACKUP_KEY], raw);

    game.deleteSaveBackup();
    assert.equal(store[BACKUP_KEY], undefined);
    assert.equal(game.saveBackup(), null);
  });
}

test('a corrupt first-version save is backed up as well', () => {
  store[OLD_SAVE_KEY] = 'not json{';
  assert.equal(game.load(), false);
  assert.equal(store[BACKUP_KEY], 'not json{');
});

test('if the backup cannot be written, the raw save is still downloadable from memory', () => {
  store[SAVE_KEY] = 'garbage';
  refuseWrites = true;
  assert.equal(game.load(), false);
  assert.equal(store[BACKUP_KEY], undefined);
  assert.equal(game.saveBackup().text, 'garbage');
});

test('no save, or a good save, leaves no backup', () => {
  assert.equal(game.load(), false);
  assert.equal(game.saveBackup(), null);
  game.newGame('LHR', 'free', 'normal');
  game.state = null;
  assert.equal(game.load(), true);
  assert.equal(store[BACKUP_KEY], undefined);
  assert.equal(game.saveBackup(), null);
  assert.equal(backupFileName(new Date(2027, 0, 9)), 'airport-manager-save-backup-2027-01-09.json');
});
