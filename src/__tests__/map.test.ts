import test from 'node:test';
import assert from 'node:assert/strict';
import { struct } from '../types/struct.js';
import { uint32, float64, fixedString } from '../types/primitives.js';
import { createMap } from '../collections/map.js';

test('AegisMap: Open-addressing flat hash table', () => {
  const UserSession = struct({
    userId: uint32,
    balance: float64,
    role: fixedString(16)
  });

  const map = createMap<any>(UserSession, {
    capacity: 64,
    keyField: 'userId'
  });

  assert.equal(map.size, 0);

  // Set entries
  map.set(1001, { balance: 500.25, role: 'admin' });
  map.set(2002, { balance: 120.00, role: 'user' });
  map.set(3003, { balance: 9999.99, role: 'vip' });

  assert.equal(map.size, 3);
  assert.equal(map.has(1001), true);
  assert.equal(map.has(9999), false);

  // Get entry
  const session = map.get(1001);
  assert.ok(session);
  assert.equal(session.userId, 1001);
  assert.equal(session.balance, 500.25);
  assert.equal(session.role, 'admin');

  // Update in place
  map.set(1001, { balance: 550.00, role: 'superadmin' });
  assert.equal(map.size, 3);
  assert.equal(map.get(1001)?.balance, 550.00);
  assert.equal(map.get(1001)?.role, 'superadmin');

  // Delete
  assert.equal(map.delete(2002), true);
  assert.equal(map.size, 2);
  assert.equal(map.has(2002), false);
});

test('AegisMap: Knuth backward-shift delete preserves colliding linear-probe chains without duplicates', () => {
  const Entry = struct({
    key: uint32,
    val: float64
  });

  // Small capacity (16) forces abundant hash collisions
  const map = createMap<any>(Entry, {
    capacity: 16,
    keyField: 'key'
  });

  // Find three distinct keys that hash to the exact same slot (mod 16)
  const colliding: number[] = [];
  for (let k = 1; colliding.length < 3; k++) {
    // Use map behavior directly: verify via fnv1a distribution across 16 buckets
    let h = 0x811c9dc5;
    h ^= (k & 0xff); h = Math.imul(h, 0x01000193);
    h ^= ((k >> 8) & 0xff); h = Math.imul(h, 0x01000193);
    h ^= ((k >> 16) & 0xff); h = Math.imul(h, 0x01000193);
    h ^= ((k >> 24) & 0xff); h = Math.imul(h, 0x01000193);
    if ((h >>> 0 & 15) === 3) {
      colliding.push(k);
    }
  }

  const [kA, kB, kC] = colliding;
  map.set(kA, { val: 11.5 });
  map.set(kB, { val: 22.5 });
  map.set(kC, { val: 33.5 });
  assert.equal(map.size, 3);

  // Delete head of collision chain (kA); kB and kC MUST remain reachable!
  assert.equal(map.delete(kA), true);
  assert.equal(map.size, 2);
  assert.equal(map.has(kA), false);
  assert.equal(map.get(kB)?.val, 22.5);
  assert.equal(map.get(kC)?.val, 33.5);

  // Updating kB must update in-place, never insert a duplicate
  map.set(kB, { val: 222.5 });
  assert.equal(map.size, 2);
  assert.equal(map.get(kB)?.val, 222.5);
  assert.equal(map.get(kC)?.val, 33.5);

  // Delete kB; kC still reachable
  assert.equal(map.delete(kB), true);
  assert.equal(map.size, 1);
  assert.equal(map.get(kC)?.val, 33.5);
});
