import test from 'node:test';
import assert from 'node:assert/strict';
import { struct } from '../types/struct.js';
import { uint32, float64 } from '../types/primitives.js';
import { AegisRingBuffer, createRingBuffer } from '../collections/ring_buffer.js';

test('AegisRingBuffer: FIFO ordering, capacity mask, overflow rejection', () => {
  const EventSchema = struct({
    eventId: uint32,
    timestamp: float64
  });

  // Request capacity 4 (exact power of 2)
  const ring = createRingBuffer<any>(EventSchema, { capacity: 4 });
  assert.equal(ring.capacity, 4);
  assert.equal(ring.length, 0);
  assert.equal(ring.isEmpty, true);

  // Enqueue 4 items
  assert.equal(ring.enqueue({ eventId: 101, timestamp: 1.0 }), true);
  assert.equal(ring.enqueue({ eventId: 102, timestamp: 2.0 }), true);
  assert.equal(ring.enqueue({ eventId: 103, timestamp: 3.0 }), true);
  assert.equal(ring.enqueue({ eventId: 104, timestamp: 4.0 }), true);

  assert.equal(ring.isFull, true);
  assert.equal(ring.length, 4);

  // 5th item rejected without allocation
  assert.equal(ring.enqueue({ eventId: 105, timestamp: 5.0 }), false);

  // Dequeue in exact FIFO order
  const item1 = ring.dequeue();
  assert.ok(item1);
  assert.equal(item1.eventId, 101);

  const item2 = ring.dequeue();
  assert.ok(item2);
  assert.equal(item2.eventId, 102);

  assert.equal(ring.length, 2);

  // EnqueueOverwrite when full
  ring.enqueue({ eventId: 105, timestamp: 5.0 });
  ring.enqueue({ eventId: 106, timestamp: 6.0 });
  assert.equal(ring.isFull, true);

  // EnqueueOverwrite pushes out oldest (103)
  ring.enqueueOverwrite({ eventId: 107, timestamp: 7.0 });
  const oldest = ring.dequeue();
  assert.ok(oldest);
  assert.equal(oldest.eventId, 104); // 103 was overwritten!
});

test('AegisRingBuffer: shared mode dequeue returns private snapshot immune to immediate producer overwrite', () => {
  const EventSchema = struct({
    eventId: uint32,
    timestamp: float64
  });

  // Capacity 2 makes slot reuse happen immediately on the next enqueue
  const producer = createRingBuffer<any>(EventSchema, { capacity: 2, shared: true });
  const consumer = AegisRingBuffer.attachShared<any>(EventSchema, producer.buffer as SharedArrayBuffer, { capacity: 2 });

  assert.equal(producer.enqueue({ eventId: 1, timestamp: 10.5 }), true);
  assert.equal(producer.enqueue({ eventId: 2, timestamp: 20.5 }), true);

  // Dequeue slot 0; producer immediately overwrites slot 0 before consumer reads fields!
  const item = consumer.dequeue();
  assert.ok(item);
  assert.equal(producer.enqueue({ eventId: 999, timestamp: 999.5 }), true);

  // Because shared dequeue copied slot 0 into private scratch BEFORE releasing HDR_TAIL,
  // item MUST still read (1, 10.5), NOT torn/overwritten (999, 999.5)!
  assert.equal(item.eventId, 1);
  assert.equal(item.timestamp, 10.5);

  const snap: Record<string, any> = {};
  assert.equal(consumer.dequeueInto(snap), true);
  assert.equal(snap.eventId, 2);
  assert.equal(snap.timestamp, 20.5);
});
