/**
 * Threading, Web Workers, and Zero-GC Atomics utilities for Aegis.js.
 * Caches full-buffer Int32Array and BigInt64Array views per SharedArrayBuffer in
 * WeakMaps so hot-path atomic calls perform zero heap allocations.
 */

const int32ViewCache = new WeakMap<SharedArrayBuffer, Int32Array>();
const bigInt64ViewCache = new WeakMap<SharedArrayBuffer, BigInt64Array>();

function getCachedInt32View(buffer: SharedArrayBuffer, byteOffset: number): [Int32Array, number] {
  if ((byteOffset & 3) !== 0 || byteOffset < 0 || byteOffset + 4 > buffer.byteLength) {
    throw new RangeError(`Atomics 32-bit byteOffset must be 4-byte aligned and in-bounds, got ${byteOffset}`);
  }
  let view = int32ViewCache.get(buffer);
  if (view === undefined) {
    view = new Int32Array(buffer, 0, buffer.byteLength >> 2);
    int32ViewCache.set(buffer, view);
  }
  return [view, byteOffset >> 2];
}

function getCachedBigInt64View(buffer: SharedArrayBuffer, byteOffset: number): [BigInt64Array, number] {
  if ((byteOffset & 7) !== 0 || byteOffset < 0 || byteOffset + 8 > buffer.byteLength) {
    throw new RangeError(`Atomics 64-bit byteOffset must be 8-byte aligned and in-bounds, got ${byteOffset}`);
  }
  let view = bigInt64ViewCache.get(buffer);
  if (view === undefined) {
    view = new BigInt64Array(buffer, 0, buffer.byteLength >> 3);
    bigInt64ViewCache.set(buffer, view);
  }
  return [view, byteOffset >> 3];
}

export const Threads = {
  /**
   * Helper to format postMessage transfer options for zero-copy buffer handoff.
   */
  transferable(buffer: ArrayBuffer): [ArrayBuffer, Transferable[]] {
    return [buffer, [buffer]];
  },

  /**
   * Zero-GC atomic operations on 32-bit integer fields across threads.
   */
  atomics: {
    add(buffer: SharedArrayBuffer, byteOffset: number, value: number): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.add(i32, idx, value);
    },
    sub(buffer: SharedArrayBuffer, byteOffset: number, value: number): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.sub(i32, idx, value);
    },
    load(buffer: SharedArrayBuffer, byteOffset: number): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.load(i32, idx);
    },
    store(buffer: SharedArrayBuffer, byteOffset: number, value: number): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.store(i32, idx, value);
    },
    compareExchange(
      buffer: SharedArrayBuffer,
      byteOffset: number,
      expected: number,
      replacement: number
    ): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.compareExchange(i32, idx, expected, replacement);
    },
    wait(buffer: SharedArrayBuffer, byteOffset: number, expected: number, timeoutMs?: number): 'ok' | 'not-equal' | 'timed-out' {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.wait(i32, idx, expected, timeoutMs);
    },
    notify(buffer: SharedArrayBuffer, byteOffset: number, count: number = 1): number {
      const [i32, idx] = getCachedInt32View(buffer, byteOffset);
      return Atomics.notify(i32, idx, count);
    }
  },

  /**
   * Zero-GC atomic operations on 64-bit BigInt fields across threads.
   */
  atomics64: {
    add(buffer: SharedArrayBuffer, byteOffset: number, value: bigint): bigint {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.add(i64, idx, value);
    },
    sub(buffer: SharedArrayBuffer, byteOffset: number, value: bigint): bigint {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.sub(i64, idx, value);
    },
    load(buffer: SharedArrayBuffer, byteOffset: number): bigint {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.load(i64, idx);
    },
    store(buffer: SharedArrayBuffer, byteOffset: number, value: bigint): bigint {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.store(i64, idx, value);
    },
    compareExchange(
      buffer: SharedArrayBuffer,
      byteOffset: number,
      expected: bigint,
      replacement: bigint
    ): bigint {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.compareExchange(i64, idx, expected, replacement);
    },
    wait(buffer: SharedArrayBuffer, byteOffset: number, expected: bigint, timeoutMs?: number): 'ok' | 'not-equal' | 'timed-out' {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.wait(i64, idx, expected, timeoutMs);
    },
    notify(buffer: SharedArrayBuffer, byteOffset: number, count: number = 1): number {
      const [i64, idx] = getCachedBigInt64View(buffer, byteOffset);
      return Atomics.notify(i64, idx, count);
    }
  }
};
