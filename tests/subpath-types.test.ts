import { expectTypeOf, it } from 'vitest'
import type { CommandBuffer, createCommandBuffer } from '../src/commands.js'
import type { createLoop, Loop, LoopOptions } from '../src/loop.js'
import type { ObserverEvent, observe } from '../src/observers.js'
import type { defineRelation, Relation } from '../src/relations.js'
import type {
  createDeltaSerializer,
  DeltaSerializer,
  DeserializeOptions,
  SerializeOptions,
  serializeWorld,
  toJSON,
  WorldSnapshot,
} from '../src/serialize.js'
import type { adoptSnapshot, TransferableSnapshot, transferableSnapshot } from '../src/worker.js'

it('exposes the types used by public subpath signatures', () => {
  expectTypeOf<ReturnType<typeof createCommandBuffer>>().toEqualTypeOf<CommandBuffer>()
  expectTypeOf<Parameters<typeof createLoop>[0]>().toEqualTypeOf<LoopOptions>()
  expectTypeOf<ReturnType<typeof createLoop>>().toEqualTypeOf<Loop>()
  expectTypeOf<Parameters<typeof observe>[2]>().toEqualTypeOf<ObserverEvent>()
  expectTypeOf<ReturnType<typeof defineRelation<number>>>().toEqualTypeOf<Relation<number>>()
  expectTypeOf<ReturnType<typeof createDeltaSerializer>>().toEqualTypeOf<DeltaSerializer>()
  expectTypeOf<Parameters<typeof serializeWorld>[1]>().toEqualTypeOf<SerializeOptions | undefined>()
  expectTypeOf<ReturnType<typeof toJSON>>().toEqualTypeOf<WorldSnapshot>()
  expectTypeOf<typeof adoptSnapshot>().parameter(1).toEqualTypeOf<DeserializeOptions | undefined>()
  expectTypeOf<ReturnType<typeof transferableSnapshot>>().toEqualTypeOf<TransferableSnapshot>()
})
