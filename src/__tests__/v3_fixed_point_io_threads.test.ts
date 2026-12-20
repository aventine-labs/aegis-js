import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Aegis,
  struct,
  createList,
  currencyCents,
  basisPoints,
  priceTicks,
  quantityLots,
  timestampNs,
  durationNs,
  fixedString,
  mulDivI64,
  mulDivRoundI64,
  IO,
  Threads
} from '../index.js';

test('Aegis v3.0 fixed-point domain types round-trip with exact binary widths', () => {
  const LedgerRow = struct({
    price: currencyCents,
    feeBps: basisPoints,
    ticks: priceTicks,
    lots: quantityLots,
    ts: timestampNs,
    ttl: durationNs
  });

  assert.equal(LedgerRow.stride, 64);
  const rows = createList<any>(LedgerRow, { capacity: 4 });
  rows.emplace(
    -9223372036854775000n,
    250,
    1234567890123n,
    50000n,
    18446744073709551000n,
    -42000000n
  );

  const cur: any = rows.cursor(0);
  assert.equal(cur.price, -9223372036854775000n);
  assert.equal(cur.feeBps, 250);
  assert.equal(cur.ticks, 1234567890123n);
  assert.equal(cur.lots, 50000n);
  assert.equal(cur.ts, 18446744073709551000n);
  assert.equal(cur.ttl, -42000000n);
});

test('mulDivI64 handles 128-bit intermediates and deterministic traps', () => {
  // Intermediate exceeds i64 max (2^62 * 4 = 2^64) yet quotient fits in i64
  const big = 1n << 62n;
  assert.equal(mulDivI64(big, 4n, 4n), big);
  assert.equal(mulDivI64(-1000n, 333n, 100n), -3330n);

  assert.throws(
    () => mulDivI64(100n, 200n, 0n),
    (err: any) => err?.trapCode === 'AEGIS_TRAP_DIV_BY_ZERO'
  );
  assert.throws(
    () => mulDivI64(9223372036854775807n, 2n, 1n),
    (err: any) => err?.trapCode === 'AEGIS_TRAP_INT_OVERFLOW'
  );
});

test('mulDivRoundI64 rounds half away from zero across signs and traps on overflow', () => {
  assert.equal(mulDivRoundI64(1n, 5n, 2n), 3n);
  assert.equal(mulDivRoundI64(-1n, 5n, 2n), -3n);
  assert.equal(mulDivRoundI64(1n, 5n, -2n), -3n);
  assert.equal(mulDivRoundI64(-1n, 5n, -2n), 3n);
  assert.equal(mulDivRoundI64(24850n, 25n, 10000n), 62n);

  assert.throws(
    () => mulDivRoundI64(10n, 10n, 0n),
    (err: any) => err?.trapCode === 'AEGIS_TRAP_DIV_BY_ZERO'
  );
  assert.throws(
    () => mulDivRoundI64(9223372036854775807n, 2n, 1n),
    (err: any) => err?.trapCode === 'AEGIS_TRAP_INT_OVERFLOW'
  );
});

test('fixedString uses zero-GC encodeInto, null-pads overwrites, and supports SharedArrayBuffer', () => {
  const Note = struct({
    label: fixedString(16)
  });

  const list = createList<any>(Note, { capacity: 2 });
  list.emplace('ABCDEFGHIJKLMNOPQRST'); // truncated cleanly to 16 bytes
  assert.equal((list.cursor(0) as any).label, 'ABCDEFGHIJKLMNOP');

  // Overwrite with shorter string must clear stale trailing bytes
  (list.cursor(0) as any).label = 'HI';
  assert.equal((list.cursor(0) as any).label, 'HI');

  // Verify SharedArrayBuffer compatibility (TextDecoder rejects direct SAB views)
  const sab = new SharedArrayBuffer(64);
  const view = new DataView(sab);
  const field = fixedString(16);
  field.setter(view, 0, 'SOVEREIGN', sab);
  assert.equal(field.getter(view, 0, sab), 'SOVEREIGN');
});

test('IO toBinary, fromBinary, and subView round-trip and reject misaligned buffers', () => {
  const Tick = Aegis.struct({
    price: currencyCents,
    bps: basisPoints
  });
  const src = Aegis.createList<any>(Tick, { capacity: 4 });
  src.emplace(10050n, 15);
  src.emplace(20100n, 30);
  src.emplace(30150n, 45);

  const raw = IO.toBinary(src);
  assert.equal(raw.byteLength, 3 * Tick.stride);

  const restored = IO.fromBinary<any>(Tick, raw);
  assert.equal(restored.length, 3);
  assert.equal((restored.cursor(1) as any).price, 20100n);
  assert.equal((restored.cursor(2) as any).bps, 45);

  const sub = IO.subView(src, 1, 2);
  assert.equal(sub.byteLength, 2 * Tick.stride);

  assert.throws(() => IO.subView(src, 2, 2), RangeError);
  assert.throws(() => IO.fromBinary(Tick, new Uint8Array(Tick.stride - 1)));
});

test('Threads transferable and SharedArrayBuffer atomics operate deterministically', () => {
  const ab = new ArrayBuffer(64);
  const [buf, transferList] = Threads.transferable(ab);
  assert.equal(buf, ab);
  assert.equal(transferList.length, 1);
  assert.equal(transferList[0], ab);

  const sab = new SharedArrayBuffer(64);
  assert.equal(Threads.atomics.store(sab, 0, 10), 10);
  assert.equal(Threads.atomics.add(sab, 0, 5), 10);
  assert.equal(Threads.atomics.load(sab, 0), 15);
  assert.equal(Threads.atomics.sub(sab, 0, 3), 15);
  assert.equal(Threads.atomics.load(sab, 0), 12);
  assert.equal(Threads.atomics.compareExchange(sab, 0, 12, 99), 12);
  assert.equal(Threads.atomics.load(sab, 0), 99);
});
