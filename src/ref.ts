// EntityRef is for in-memory use within the world that issued it.

import { isAliveInternal, unpackGen, unpackIdx } from './internal/entity.js'
import type { EntityId, World } from './internal/types.js'
import { getWorldState } from './internal/world.js'

/**
 * Generation-checked entity reference.
 *
 * Holds the packed EntityId, world id and reset epoch. A reset invalidates all prior refs.
 * Within an epoch, a slot's generation wraps after 2^generationBits recycles
 * (256 by default), so a very old ref can resolve again. For frequently recycled
 * slots with long-lived refs, increase generationBits via
 * `createWorld({ indexBits, generationBits })` (indexBits + generationBits <= 32).
 * Use `deref(world, ref)` to validate and retrieve the live entity id.
 *
 * The phantom type `T` allows callers to distinguish reference kinds at the
 * type system level — e.g. `EntityRef<'bullet'>` vs `EntityRef<'player'>` —
 * without any runtime overhead.
 *
 * @example
 * const ref = refOf<'bullet'>(world, e)
 * // later, in a system:
 * const live = deref(world, ref)
 * if (live !== null) {
 *   // entity is still alive with the same generation
 * }
 */
export interface EntityRef<T = unknown> {
  /** Slot and generation packed using the originating world's bit layout. */
  readonly id: EntityId // packed value (index + generation)
  /** A different world cannot resolve this reference, even with an identical entity ID. */
  readonly worldId: number // world.id — guards against cross-world deref
  /**
   * Starts at zero and records the number of resets at capture. The next reset invalidates the
   * reference.
   */
  readonly epoch: number // world reset counter at creation of this ref
  readonly __phantom?: T // phantom type tag; zero runtime size
}

/**
 * Thrown by `refOf` when the entity is not alive.
 * `deref` and `aliveRef` never throw for a live (registered, non-disposed)
 * world — they return null/false. Both still throw `EcsError` if `world`
 * itself has already been disposed (`disposeWorld`), same as any other call
 * that resolves world state.
 */
export class EntityNotAliveError extends Error {
  readonly eid: number
  constructor(eid: number) {
    super(`aiecsjs: entity ${eid} is not alive`)
    this.name = 'EntityNotAliveError'
    this.eid = eid
  }
}

/**
 * Create a generation-checked reference to a live entity.
 *
 * @throws {EntityNotAliveError} if the entity is not alive (dead, never created, or eid === 0).
 *
 * The returned object is frozen. `id` is the packed EntityId; `worldId` is
 * the world's numeric id and `epoch` is its current reset counter.
 *
 * The function may be called on the hot path — each call returns a new object
 * but performs no allocation beyond that.
 */
export function refOf<T = unknown>(world: World, entity: EntityId): EntityRef<T> {
  const state = getWorldState(world)
  if (!isAliveInternal(state, entity as number)) {
    throw new EntityNotAliveError(entity as number)
  }
  return Object.freeze({ id: entity, worldId: state.id, epoch: state.epoch })
}

/**
 * Resolve a ref to its live EntityId, or return null if stale.
 *
 * Returns null when any of the following hold:
 * 1. `ref.worldId !== state.id` or `ref.epoch !== state.epoch` — different world or reset epoch
 * 2. slot index at or above world capacity — index out-of-bounds
 * 3. slot index zero — sentinel slot
 * 4. entity is not in any archetype's entityRow (slot released)
 * 5. generation mismatch → ABA: old ref points at recycled slot
 *
 * Never throws for a live world. Throws `EcsError` if `world` has already
 * been disposed via `disposeWorld` — call this before disposal, or catch it
 * during teardown, if you need this check to run past a world's lifetime.
 */
export function deref<T = unknown>(world: World, ref: EntityRef<T>): EntityId | null {
  const state = getWorldState(world)

  if (ref.worldId !== state.id || ref.epoch !== state.epoch) return null

  const eid = ref.id as number
  const idx = unpackIdx(eid, state.options)

  // Sentinel and OOB guards
  if (idx <= 0) return null
  if (idx >= state.capacity) return null

  // Archetype membership check
  const archId = state.entityArchetype[idx] ?? 0
  const arch = state.archetypes[archId]
  if (!arch) return null
  if (!arch.entityRow.has(ref.id)) return null

  // Generation match — the core ABA protection
  const storedGen = state.generations[idx] ?? 0
  const refGen = unpackGen(eid, state.options)
  if (storedGen !== refGen) return null

  return ref.id
}

/**
 * Boolean guard form of `deref`. Equivalent to `deref(world, ref) !== null`.
 * Use in guard clauses when you do not need the resolved EntityId.
 *
 * Never throws for a live world; see `deref` for the disposed-world case.
 */
export function aliveRef<T = unknown>(world: World, ref: EntityRef<T>): boolean {
  return deref(world, ref) !== null
}
