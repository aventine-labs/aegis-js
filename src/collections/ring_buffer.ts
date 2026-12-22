import { StructDefinition } from '../types/struct.js';
import { Cursor } from '../cursor/cursor.js';

export interface RingBufferOptions {
  capacity: number; // Rounded up to nearest power of 2 for fast bitmask arithmetic (max 2^30)
  shared?: boolean;
  overwrite?: boolean;
}

const MAX_RING_CAPACITY = 0x40000000; // 2^30 (prevents signed 32-bit shift overflow)
const SHARED_HEADER_BYTES = 64;       // Dedicated 64-byte cache line for atomic head/tail/count/capacity
const HDR_HEAD = 0;
const HDR_TAIL = 1;
const HDR_COUNT = 2;
const HDR_CAPACITY = 3;

function alignUp64(n: number): number {
  return (n + 63) & ~63;
}

function nextPowerOfTwoSafe(requested: number): number {
  if (!Number.isFinite(requested) || !Number.isInteger(requested) || requested < 1 || requested > MAX_RING_CAPACITY) {
    throw new RangeError(`AegisRingBuffer capacity must be an integer in [1, ${MAX_RING_CAPACITY}], got ${requested}`);
  }
  let cap = 1;
  while (cap < requested) {
    cap *= 2;
  }
  return cap;
}

/**
 * AegisRingBuffer: High-throughput circular FIFO ring buffer.
 * Ideal for audio processing, real-time WebSocket ingestion, and telemetry logging.
 * Zero memory allocations during enqueue and dequeue.
 * When `shared: true`, stores `head`, `tail`, `count`, and `capacity` inside a dedicated
 * 64-byte cache-line-aligned atomic header in the backing SharedArrayBuffer so multiple
 * worker threads can attach via `AegisRingBuffer.attachShared(...)`.
 */
export class AegisRingBuffer<T = any> {
  public readonly struct: StructDefinition<any>;
  private _buffer: ArrayBufferLike;
  private _cursor: Cursor<T>;
  private _capacity: number;
  private _mask: number;
  private _head: number = 0; // Local write pointer (non-shared mode)
  private _tail: number = 0; // Local read pointer (non-shared mode)
  private _count: number = 0;
  private _shared: boolean;
  private _overwrite: boolean;
  private _atomicHeader: Int32Array | null = null;
  private _headerByteOffset: number = 0;
  private _scratchBuffer: ArrayBuffer | null = null;
  private _scratchCursor: Cursor<T> | null = null;
  private _dataBytesView: Uint8Array | null = null;
  private _scratchBytesView: Uint8Array | null = null;

  constructor(structDef: StructDefinition<any>, options: RingBufferOptions, existingSharedBuffer?: SharedArrayBuffer) {
    this.struct = structDef;
    this._shared = options.shared ?? (existingSharedBuffer !== undefined);
    this._overwrite = options.overwrite ?? false;

    const cap = nextPowerOfTwoSafe(options.capacity);
    this._capacity = cap;
    this._mask = cap - 1;

    const dataBytes = this._capacity * structDef.stride;
    if (this._shared) {
      const hdrOffset = alignUp64(dataBytes);
      const totalBytes = hdrOffset + SHARED_HEADER_BYTES;
      if (existingSharedBuffer !== undefined) {
        if (existingSharedBuffer.byteLength < totalBytes) {
          throw new RangeError(
            `SharedArrayBuffer too small for AegisRingBuffer: need ${totalBytes} bytes, got ${existingSharedBuffer.byteLength}`
          );
        }
        this._buffer = existingSharedBuffer;
        this._headerByteOffset = hdrOffset;
        this._atomicHeader = new Int32Array(this._buffer, hdrOffset, 4);
        const storedCap = Atomics.load(this._atomicHeader, HDR_CAPACITY);
        if (storedCap !== 0 && storedCap !== this._capacity) {
          throw new RangeError(
            `SharedArrayBuffer capacity mismatch: header has ${storedCap}, requested ${this._capacity}`
          );
        }
        if (storedCap === 0) {
          Atomics.store(this._atomicHeader, HDR_CAPACITY, this._capacity);
        }
      } else {
        this._buffer = new SharedArrayBuffer(totalBytes);
        this._headerByteOffset = hdrOffset;
        this._atomicHeader = new Int32Array(this._buffer, hdrOffset, 4);
        Atomics.store(this._atomicHeader, HDR_HEAD, 0);
        Atomics.store(this._atomicHeader, HDR_TAIL, 0);
        Atomics.store(this._atomicHeader, HDR_COUNT, 0);
        Atomics.store(this._atomicHeader, HDR_CAPACITY, this._capacity);
      }
      this._scratchBuffer = new ArrayBuffer(structDef.stride);
      this._scratchCursor = new Cursor<T>(structDef, this._scratchBuffer, 0);
      this._dataBytesView = new Uint8Array(this._buffer, 0, dataBytes);
      this._scratchBytesView = new Uint8Array(this._scratchBuffer);
    } else {
      this._buffer = new ArrayBuffer(dataBytes);
    }
    this._cursor = new Cursor<T>(structDef, this._buffer, 0);
  }

  /**
   * Attach a worker thread or peer view to an existing shared AegisRingBuffer backing SAB.
   */
  public static attachShared<T = any>(
    structDef: StructDefinition<any>,
    sharedBuffer: SharedArrayBuffer,
    options: Omit<RingBufferOptions, 'shared'>
  ): AegisRingBuffer<T> {
    return new AegisRingBuffer<T>(structDef, { ...options, shared: true }, sharedBuffer);
  }

  public get capacity(): number {
    return this._capacity;
  }

  public get isShared(): boolean {
    return this._shared;
  }

  public get headerByteOffset(): number {
    return this._headerByteOffset;
  }

  public get length(): number {
    if (this._atomicHeader !== null) {
      const head = Atomics.load(this._atomicHeader, HDR_HEAD);
      const tail = Atomics.load(this._atomicHeader, HDR_TAIL);
      return (head - tail) & 0x7fffffff;
    }
    return this._count;
  }

  public get isFull(): boolean {
    return this.length >= this._capacity;
  }

  public get isEmpty(): boolean {
    return this.length === 0;
  }

  public get buffer(): ArrayBufferLike {
    return this._buffer;
  }

  /**
   * Enqueue a new item into the ring buffer.
   * Returns false if the buffer is full (zero-allocation overflow rejection).
   */
  public enqueue(item: Partial<T> | Record<string, any>): boolean {
    if (this._atomicHeader !== null) {
      // Lock-free Lamport SPSC protocol: producer owns HDR_HEAD, consumer owns HDR_TAIL.
      const head = Atomics.load(this._atomicHeader, HDR_HEAD);
      const tail = Atomics.load(this._atomicHeader, HDR_TAIL);
      const count = (head - tail) & 0x7fffffff;
      if (count >= this._capacity) {
        return false;
      }
      const slot = head & this._mask;
      this._cursor.moveTo(slot).copyFrom(item);
      // Release-store HDR_HEAD strictly AFTER payload bytes are written
      Atomics.store(this._atomicHeader, HDR_HEAD, (head + 1) & 0x7fffffff);
      Atomics.store(this._atomicHeader, HDR_COUNT, count + 1);
      Atomics.notify(this._atomicHeader, HDR_HEAD, 1);
      return true;
    }
    if (this._count >= this._capacity) {
      return false; // Queue is full
    }
    const slot = this._head & this._mask;
    this._cursor.moveTo(slot).copyFrom(item);
    this._head++;
    this._count++;
    return true;
  }

  /**
   * Overwrite enqueue: If full, automatically overwrites the oldest element.
   * Essential for continuous real-time telemetry and sliding window logs.
   */
  public enqueueOverwrite(item: Partial<T> | Record<string, any>): void {
    if (this._atomicHeader !== null) {
      const head = Atomics.load(this._atomicHeader, HDR_HEAD);
      let tail = Atomics.load(this._atomicHeader, HDR_TAIL);
      if (((head - tail) & 0x7fffffff) >= this._capacity) {
        tail = (tail + 1) & 0x7fffffff;
        Atomics.store(this._atomicHeader, HDR_TAIL, tail);
      }
      const slot = head & this._mask;
      this._cursor.moveTo(slot).copyFrom(item);
      Atomics.store(this._atomicHeader, HDR_HEAD, (head + 1) & 0x7fffffff);
      Atomics.store(this._atomicHeader, HDR_COUNT, ((head + 1 - tail) & 0x7fffffff));
      Atomics.notify(this._atomicHeader, HDR_HEAD, 1);
      return;
    }
    if (this._count >= this._capacity) {
      this._tail++;
      this._count--;
    }
    const slot = this._head & this._mask;
    this._cursor.moveTo(slot).copyFrom(item);
    this._head++;
    this._count++;
  }

  /**
   * Dequeue the oldest item. In shared mode, copies slot bytes into a private
   * zero-allocation scratch buffer BEFORE advancing HDR_TAIL so a concurrent
   * producer thread can never overwrite the slot mid-read.
   */
  public dequeue(): T | null {
    if (this._atomicHeader !== null) {
      const tail = Atomics.load(this._atomicHeader, HDR_TAIL);
      const head = Atomics.load(this._atomicHeader, HDR_HEAD);
      if (tail === head) {
        return null;
      }
      const slot = tail & this._mask;
      const stride = this.struct.stride;
      const off = slot * stride;
      // Copy slot bytes to private consumer-local scratch BEFORE releasing slot to producer
      this._scratchBytesView!.set(this._dataBytesView!.subarray(off, off + stride));
      const nextTail = (tail + 1) & 0x7fffffff;
      Atomics.store(this._atomicHeader, HDR_TAIL, nextTail);
      Atomics.store(this._atomicHeader, HDR_COUNT, (head - nextTail) & 0x7fffffff);
      return this._scratchCursor!.moveTo(0) as unknown as T;
    }
    if (this._count === 0) {
      return null;
    }
    const slot = this._tail & this._mask;
    const item = this._cursor.moveTo(slot) as unknown as T;
    this._tail++;
    this._count--;
    return item;
  }

  /**
   * Dequeue directly into a caller-supplied plain object snapshot before releasing the slot.
   */
  public dequeueInto(target: Record<string, any>): boolean {
    const item = this.dequeue();
    if (item === null) return false;
    for (const field of this.struct.fields) {
      target[field.name] = (item as any)[field.name];
    }
    return true;
  }

  /**
   * Push an item into the ring buffer.
   * If overwrite mode is enabled and the buffer is full, overwrites the oldest element.
   * Otherwise returns false when full.
   */
  public push(item: Partial<T> | Record<string, any>): boolean {
    if (this._overwrite) {
      this.enqueueOverwrite(item);
      return true;
    }
    return this.enqueue(item);
  }

  /**
   * Pop the oldest item. Returns cursor pointing to the item, or null if empty.
   */
  public pop(): T | null {
    return this.dequeue();
  }

  /**
   * Peek at the oldest item without removing it.
   */
  public peek(): T | null {
    if (this._atomicHeader !== null) {
      const tail = Atomics.load(this._atomicHeader, HDR_TAIL);
      const head = Atomics.load(this._atomicHeader, HDR_HEAD);
      if (tail === head) return null;
      const slot = tail & this._mask;
      return this._cursor.moveTo(slot) as unknown as T;
    }
    if (this._count === 0) return null;
    const slot = this._tail & this._mask;
    return this._cursor.moveTo(slot) as unknown as T;
  }

  public clear(): void {
    if (this._atomicHeader !== null) {
      Atomics.store(this._atomicHeader, HDR_HEAD, 0);
      Atomics.store(this._atomicHeader, HDR_TAIL, 0);
      Atomics.store(this._atomicHeader, HDR_COUNT, 0);
      return;
    }
    this._head = 0;
    this._tail = 0;
    this._count = 0;
  }
}

export function createRingBuffer<T>(
  structDef: StructDefinition<any>,
  options: RingBufferOptions
): AegisRingBuffer<T> {
  return new AegisRingBuffer<T>(structDef, options);
}
