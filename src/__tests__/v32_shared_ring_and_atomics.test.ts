import test from 'node:test';
import assert from 'node:assert/strict';
import {
  struct,
  createList,
  priceTicks,
  uint32,
  float64,
  AegisRingBuffer,
  createRingBuffer,
  Threads
} from '../index.js';

test('PriceTicks enforces unsigned u64 parity with Aegis compiler and rejects negatives', () => {
  const BookEntry = struct({ ticks: priceTicks });
  const list = createList<any>(BookEntry, { capacity: 2 });
  const highU64 = 18446744073709551000n; // > INT64_MAX (requires u64)
  list.emplace(highU64);
  assert.equal((list.cursor(0) as any).ticks, highU64);

  assert.throws(() => {
    (list.cursor(0) as any).ticks = -1n;
  }, /AEGIS_TRAP_CAST_OVERFLOW/);
});

test('AegisRingBuffer shared mode shares atomic head/tail/count across attached peers and guards capacity overflow', () => {
  const Frame = struct({ seq: uint32, val: float64 });

  // Guard against signed 32-bit shift overflow and invalid capacities
  assert.throws(() => createRingBuffer<any>(Frame, { capacity: 0 }), RangeError);
  assert.throws(() => createRingBuffer<any>(Frame, { capacity: -4 }), RangeError);
  assert.throws(() => createRingBuffer<any>(Frame, { capacity: 0x50000000 }), RangeError);

  const producer = createRingBuffer<any>(Frame, { capacity: 4, shared: true });
  assert.equal(producer.isShared, true);
  assert.ok(producer.buffer instanceof SharedArrayBuffer);

  // Consumer attaches to the exact same SharedArrayBuffer
  const consumer = AegisRingBuffer.attachShared<any>(Frame, producer.buffer as SharedArrayBuffer, { capacity: 4 });
  assert.equal(consumer.length, 0);

  assert.equal(producer.enqueue({ seq: 11, val: 3.5 }), true);
  assert.equal(producer.enqueue({ seq: 22, val: 7.25 }), true);
  assert.equal(consumer.length, 2);

  const first = consumer.dequeue();
  assert.ok(first);
  assert.equal(first.seq, 11);
  assert.equal(first.val, 3.5);
  assert.equal(producer.length, 1);

  consumer.clear();
  assert.equal(producer.length, 0);
  assert.equal(consumer.dequeue(), null);
});

test('Threads.atomics and Threads.atomics64 operate zero-GC with alignment validation and wait/notify', () => {
  const sab = new SharedArrayBuffer(64);

  assert.equal(Threads.atomics.store(sab, 0, 10), 10);
  assert.equal(Threads.atomics.add(sab, 0, 5), 10);
  assert.equal(Threads.atomics.load(sab, 0), 15);
  assert.equal(Threads.atomics.compareExchange(sab, 0, 15, 42), 15);
  assert.equal(Threads.atomics.load(sab, 0), 42);
  assert.equal(Threads.atomics.notify(sab, 0, 1), 0);

  // 64-bit BigInt atomics on 8-byte aligned offset
  assert.equal(Threads.atomics64.store(sab, 8, 1000000000000n), 1000000000000n);
  assert.equal(Threads.atomics64.add(sab, 8, 250n), 1000000000000n);
  assert.equal(Threads.atomics64.sub(sab, 8, 50n), 1000000000250n);
  assert.equal(Threads.atomics64.load(sab, 8), 1000000000200n);
  assert.equal(Threads.atomics64.compareExchange(sab, 8, 1000000000200n, 999n), 1000000000200n);
  assert.equal(Threads.atomics64.load(sab, 8), 999n);
  assert.equal(Threads.atomics64.notify(sab, 8, 1), 0);

  // Misaligned offsets must fail closed
  assert.throws(() => Threads.atomics.load(sab, 2), RangeError);
  assert.throws(() => Threads.atomics64.load(sab, 4), RangeError);
});
