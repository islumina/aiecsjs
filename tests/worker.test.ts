import { describe, expect, it } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import {
  addComponent,
  createEntity,
  createWorld,
  defineComponent,
  defineObjectComponent,
  destroyEntity,
  EcsError,
  getComponent,
  getEntityIndex,
  getWorldSize,
  hasComponent,
  IS_SAB_SUPPORTED,
  removeComponent,
  resetWorld,
  type SoAColumns,
  setComponent,
  Types,
} from '../src/index.js'
import type { TransferableSnapshot } from '../src/internal/types.js'
import { adoptSnapshot, attachWorld, detachWorld, transferableSnapshot } from '../src/worker.js'

describe('worker / SAB', () => {
  const Position = defineComponent({ x: Types.f32, y: Types.f32 })

  it('IS_SAB_SUPPORTED is a boolean', () => {
    expect(typeof IS_SAB_SUPPORTED).toBe('boolean')
  })

  it.skipIf(!IS_SAB_SUPPORTED)('transferableSnapshot produces a SAB + meta', () => {
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 1, y: 2 })
    const snap = transferableSnapshot(w)
    expect(snap.buffer).toBeDefined()
    expect(snap.meta.magic).toBe(0x41494543)
    expect(snap.meta.aiecsjsVersion).toBe(pkg.version)
  })

  it.skipIf(!IS_SAB_SUPPORTED)('adoptSnapshot rebuilds a usable world', () => {
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 5, y: 6 })
    const snap = transferableSnapshot(w)
    const w2 = adoptSnapshot(snap)
    expect(hasComponent(w2, e as any, Position)).toBe(true)
  })

  it('adoptSnapshot and attachWorld restore independent SoA and AoS data', () => {
    const Stats = defineObjectComponent(() => ({ hp: 10 }))
    const source = createWorld()
    const eid = createEntity(source)
    addComponent(source, eid, Position, { x: 1 })
    addComponent(source, eid, Stats)
    const snap = transferableSnapshot(source)
    const first = adoptSnapshot(snap)
    setComponent(first, eid, Position, { x: 2 })
    setComponent(first, eid, Stats, { hp: 5 })

    const second = attachWorld(snap.buffer)
    const i = getEntityIndex(eid)
    expect((getComponent(first, eid, Position) as SoAColumns).x?.[i]).toBe(2)
    expect(getComponent(first, eid, Stats)).toEqual({ hp: 5 })
    expect((getComponent(second, eid, Position) as SoAColumns).x?.[i]).toBe(1)
    expect(getComponent(second, eid, Stats)).toEqual({ hp: 10 })
  })

  it.skipIf(!IS_SAB_SUPPORTED)('attachWorld + readOnly prevents mutations', async () => {
    const { removeComponent, destroyEntity } = await import('../src/index.js')
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    const snap = transferableSnapshot(w)
    const view = attachWorld(snap.buffer, { readOnly: true })
    // All three mutation paths are guarded.
    expect(() => createEntity(view)).toThrow(/read-only/)
    expect(() => addComponent(view, e as any, Position, { x: 1, y: 1 })).toThrow(/read-only/)
    expect(() => removeComponent(view, e as any, Position)).toThrow(/read-only/)
    expect(() => destroyEntity(view, e as any)).toThrow(/read-only/)
  })

  // 0.6.0: resetWorld joins the other mutators in rejecting a read-only world;
  // every read-only guard throws EcsError.
  it.skipIf(!IS_SAB_SUPPORTED)(
    'read-only world: every mutator, resetWorld included, throws EcsError',
    () => {
      const w = createWorld()
      const e = createEntity(w)
      addComponent(w, e, Position, { x: 0, y: 0 })
      const view = attachWorld(transferableSnapshot(w).buffer, { readOnly: true })
      expect(() => resetWorld(view)).toThrow(EcsError)
      expect(() => resetWorld(view)).toThrow('aiecsjs: cannot mutate a read-only world')
      expect(getWorldSize(view)).toBe(1)
      expect(hasComponent(view, e, Position)).toBe(true)
      expect(() => createEntity(view)).toThrow(EcsError)
      expect(() => destroyEntity(view, e)).toThrow(EcsError)
      expect(() => addComponent(view, e, Position, { x: 1, y: 1 })).toThrow(EcsError)
      expect(() => removeComponent(view, e, Position)).toThrow(EcsError)
      expect(() => setComponent(view, e, Position, { x: 1 })).toThrow(EcsError)
    },
  )

  it('adoptSnapshot rejects a missing snapshot / meta with EcsError', () => {
    expect(() => adoptSnapshot(undefined as unknown as TransferableSnapshot)).toThrow(EcsError)
    expect(() => adoptSnapshot({} as TransferableSnapshot)).toThrow(/wrong magic/)
  })

  it.skipIf(!IS_SAB_SUPPORTED)('detachWorld removes the world from the registry', () => {
    const w = createWorld()
    const snap = transferableSnapshot(w)
    const view = attachWorld(snap.buffer)
    detachWorld(view)
    // Subsequent ops on `view` should fail since the world is destroyed.
    expect(() => createEntity(view)).toThrow()
  })

  it('detachWorld ignores a nullish world handle like destroyWorld', () => {
    expect(() => detachWorld(null as never)).not.toThrow()
    expect(() => detachWorld(undefined as never)).not.toThrow()
  })

  // ECS-B-02: the rewritten Multi-threading Guide mirrors the working "For AI
  // Agents" §4 pattern. The old guide was doubly broken: it posted a
  // user-allocated SAB via createWorld({ buffer }) (inert — the world never
  // writes it) and imported adoptSnapshot from the root entry (which does not
  // export it). This test walks the corrected shape end to end:
  //   main:   worker.postMessage(transferableSnapshot(world))
  //   worker: const world = adoptSnapshot(e.data)
  // structuredClone stands in for the structured-clone step postMessage performs.
  it.skipIf(!IS_SAB_SUPPORTED)(
    'guide postMessage shape: post transferableSnapshot, adopt e.data',
    () => {
      const Velocity = defineComponent({ x: Types.f32, y: Types.f32 })
      const world = createWorld()
      const e = createEntity(world)
      addComponent(world, e, Position, { x: 3, y: 4 })
      addComponent(world, e, Velocity, { x: 1, y: -1 })

      // main.ts side — post the snapshot object verbatim (NOT { buffer, meta: ... }).
      const messageData = transferableSnapshot(world)
      // The posted payload carries exactly the documented shape.
      expect(messageData).toHaveProperty('buffer')
      expect(messageData).toHaveProperty('meta')

      // The structured-clone boundary a real postMessage crosses.
      const received = structuredClone(messageData)

      // worker side — adoptSnapshot reads the whole received object (`e.data`).
      const workerWorld = adoptSnapshot(received)
      expect(hasComponent(workerWorld, e as any, Position)).toBe(true)
      expect(hasComponent(workerWorld, e as any, Velocity)).toBe(true)
    },
  )
})
