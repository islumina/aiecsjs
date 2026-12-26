import { clearAllEntityStorages, dispatchDestroyMaskChange } from './component.js'
import { EcsError } from './errors.js'
import { shared } from './registry.js'
import type { EntityId, ResolvedWorldOptions, World, WorldState } from './types.js'
import { addRow, ensureCapacity, getWorldState, removeRow } from './world.js'

// --- Default bit layout constants (used by public getEntityIndex / getEntityGeneration / packEntity) ---
// These use the default 24/8 split. See §4.4 limitation: callers using non-default
// createWorld({ indexBits, generationBits }) should not rely on these functions for unpacking.
export const DEFAULT_INDEX_BITS = 24
export const DEFAULT_GENERATION_BITS = 8
export const DEFAULT_INDEX_MASK = (1 << DEFAULT_INDEX_BITS) - 1
export const DEFAULT_GENERATION_MASK = (1 << DEFAULT_GENERATION_BITS) - 1

// --- Internal pack/unpack helpers (world-options-aware) ---

export function packEid(idx: number, gen: number, opts: ResolvedWorldOptions): EntityId {
  // `>>> 0` normalises to unsigned: for generation ≥ 128 (default 8-bit gen) the
  // signed `<<`/`|` would yield a negative number that diverges from the unsigned
  // value stored in `arch.entities` (Uint32Array), breaking entityRow lookups for
  // query-iterated high-generation entities. Keep EntityId a non-negative int32.
  return ((((gen & opts.generationMask) << opts.indexBits) | (idx & opts.indexMask)) >>>
    0) as EntityId
}

export function unpackIdx(eid: number, opts: ResolvedWorldOptions): number {
  return eid & opts.indexMask
}

export function unpackGen(eid: number, opts: ResolvedWorldOptions): number {
  return (eid >>> opts.indexBits) & opts.generationMask
}

/**
 * Returns the packed ID of an empty entity, reusing freed slots before growing storage. Throws
 * EcsError if the world is disposed or read-only, or all maxEntities minus one usable slots are
 * occupied.
 */
export function createEntity(world: World): EntityId {
  const state = getWorldState(world)
  if (state.readOnly) {
    throw new EcsError('aiecsjs: cannot createEntity on a read-only world (worker-attached)')
  }

  let idx: number
  if (state.freeList.length > 0) {
    idx = state.freeList.pop()!
  } else {
    if (state.nextFreshIndex >= state.options.maxEntities) {
      throw new EcsError(`aiecsjs: reached maxEntities ${state.options.maxEntities}`)
    }
    if (state.nextFreshIndex >= state.capacity) {
      ensureCapacity(state, state.nextFreshIndex + 1)
    }
    idx = state.nextFreshIndex++
  }

  return placeEntity(state, idx)
}

// Make the free slot `idx` a live, component-less entity in the empty
// archetype (0) at the slot's current generation; returns its packed id.
function placeEntity(state: WorldState, idx: number): EntityId {
  const eid = packEid(idx, state.generations[idx] ?? 0, state.options)
  const arch = state.archetypes[0]
  if (!arch) throw new EcsError('aiecsjs: missing empty archetype')
  addRow(arch, eid)
  state.entityArchetype[idx] = 0
  state.entityMask.fill(
    0,
    idx * state.options.maskWordCount,
    (idx + 1) * state.options.maskWordCount,
  )
  state.size++
  return eid
}

// Ensure a LIVE entity occupies slot `idx`, returning its packed EntityId.
// Used by delta apply() to materialise a replica entity at the SAME slot the
// source used (the wire stores raw slot indices), so a source eid keeps
// addressing the replica by slot. Mirrors createEntity's placement but targets
// a specific slot:
//   - slot already live          -> reuse it (return its current packed id)
//   - slot in the freeList       -> reclaim it
//   - slot beyond the frontier   -> advance nextFreshIndex, pushing the skipped
//                                   slots onto the freeList so they remain
//                                   allocatable (mirrors holes in the source)
// The slot's CURRENT generation is used (never gen=0), so a replica whose
// generation has advanced is handled without a dead-entity throw.
export function ensureEntityAtSlot(state: WorldState, idx: number): EntityId {
  if (state.readOnly) {
    throw new EcsError('aiecsjs: cannot create entities on a read-only world (worker-attached)')
  }
  if (idx <= 0 || idx >= state.options.maxEntities) {
    /* v8 ignore next — defensive: apply() pre-guards the eid range */
    throw new EcsError(`aiecsjs: slot index ${idx} out of range`)
  }
  if (idx >= state.capacity) ensureCapacity(state, idx + 1)

  const gen = state.generations[idx] ?? 0
  const eid = packEid(idx, gen, state.options)
  if (isAliveInternal(state, eid)) return eid // already live — reuse

  // Reclaim the free slot.
  if (idx >= state.nextFreshIndex) {
    // Free the slots we skip over so they can still be allocated later.
    for (let s = state.nextFreshIndex; s < idx; s++) state.freeList.push(s)
    state.nextFreshIndex = idx + 1
  } else {
    // Below the frontier, so the slot must be in the freeList — remove it.
    const pos = state.freeList.lastIndexOf(idx)
    if (pos !== -1) {
      const last = state.freeList.length - 1
      state.freeList[pos] = state.freeList[last]!
      state.freeList.pop()
    }
  }

  return placeEntity(state, idx)
}

/**
 * Notifies removal observers before clearing edges and components, then advances the generation
 * and frees the slot. Dead IDs and repeated calls during destruction are ignored. Throws EcsError
 * for disposed or read-only worlds.
 */
export function destroyEntity(world: World, eid: EntityId): void {
  const state = getWorldState(world)
  if (state.readOnly) {
    throw new EcsError('aiecsjs: cannot destroyEntity on a read-only world')
  }
  if (!isAliveInternal(state, eid)) return
  // Reentrancy guard: a teardown handler (onRemove / observe / relation cleanup)
  // that destroys this same entity again is a no-op. Without it the nested call
  // runs a full teardown and the outer call then finishes anyway, pushing the
  // slot onto the freeList twice and double-decrementing size.
  if (state.destroying.has(eid)) return

  const idx = eid & state.options.indexMask

  // Fire onRemove for every component the entity has, plus reactive exit
  // (Late-bound to avoid circular imports — done via observers module.)
  state.destroying.add(eid)
  let owned: boolean
  try {
    shared.hooks.destroyObservers?.dispatchDestroyObservers(state, eid)
  } finally {
    // resetWorld / destroyWorld clear the set, so a missing entry means a
    // handler already wiped this entity's slot.
    owned = state.destroying.delete(eid)
  }
  if (!owned || state.destroyed || !isAliveInternal(state, eid)) return

  // A reset handler may already have created new edges at this slot.
  cleanupRelationsOnDestroy(state, eid)

  // Read the mask AFTER teardown handlers ran: component changes they made on
  // this entity (removeComponent / addComponent) already recorded their own
  // reactive enter/exit, so the exit notification below must start from the
  // live mask or those components would be reported twice.
  const arch = state.archetypes[state.entityArchetype[idx]!]!

  // Zero the SoA columns / undefine the AoS slots the entity owned, before
  // the mask is cleared. Without this, destroyed entities leave stale data
  // visible to snapshots and serialisation.
  clearAllEntityStorages(state, eid)

  // Swap-pop from its archetype (isAliveInternal above proved it exists)
  removeRow(arch, eid)

  // Notify the REACTIVE enter/exit surface that the entity is leaving every
  // query it was matching. destroyEntity clears the mask wholesale rather than
  // routing through removeComponent, so without this exitQuery buffers stay
  // empty on destroy (asymmetric with observe(q,'remove')). We pass the
  // post-teardown snapshot; the helper computes post-state = empty mask
  // (component absent).
  if (shared.hooks.maskChange) dispatchDestroyMaskChange(state, eid, arch.mask)

  // Wipe state
  state.entityArchetype[idx] = 0
  state.entityMask.fill(
    0,
    idx * state.options.maskWordCount,
    (idx + 1) * state.options.maskWordCount,
  )
  // Bump generation — use generationMask so non-default generationBits wraps correctly
  state.generations[idx] = ((state.generations[idx] ?? 0) + 1) & state.options.generationMask

  // freeList stores raw idx (not packed); createEntity packs on re-use
  state.freeList.push(idx)
  state.size--
}

/**
 * Checks whether this exact packed ID is live in the world, including its generation. Throws
 * EcsError after disposal.
 */
export function entityExists(world: World, eid: EntityId): boolean {
  const state = getWorldState(world)
  return isAliveInternal(state, eid)
}

export function isAliveInternal(state: WorldState, eid: number): boolean {
  const idx = eid & state.options.indexMask
  if (idx <= 0) return false
  if (idx >= state.capacity) return false
  const archId = state.entityArchetype[idx] ?? 0
  const arch = state.archetypes[archId]
  if (!arch) return false
  if (!arch.entityRow.has(eid)) return false
  // Generation comparison: packed eid must match stored generation
  const storedGen = state.generations[idx] ?? 0
  const refGen = (eid >>> state.options.indexBits) & state.options.generationMask
  return storedGen === refGen
}

/**
 * Extract the index portion of a packed entity ID.
 *
 * Uses the default 24-bit index layout. If you created the world with a
 * non-default `indexBits`, use the slot passed by `forEachEntityIndexed`.
 */
export function getEntityIndex(eid: EntityId): number {
  return (eid as number) & DEFAULT_INDEX_MASK
}

/**
 * Extract the generation portion of a packed entity ID.
 *
 * Reads the top eight bits assuming a 24-bit index. For other layouts,
 * use `EntityRef` and `deref` to check liveness without unpacking the ID.
 */
export function getEntityGeneration(eid: EntityId): number {
  return ((eid as number) >>> DEFAULT_INDEX_BITS) & DEFAULT_GENERATION_MASK
}

/**
 * Pack an index and generation into an EntityId using the default 24/8 bit layout.
 *
 * Uses the default `indexBits=24, generationBits=8`. If you created the world
 * with non-default bit sizes, this will produce values with incorrect layout.
 * Use `EntityRef` and `deref` for portable cross-world identity matching.
 */
export function packEntity(index: number, generation: number): EntityId {
  // `>>> 0` normalises to unsigned — see packEid. Keeps EntityId a non-negative int32.
  return ((((generation & DEFAULT_GENERATION_MASK) << DEFAULT_INDEX_BITS) |
    (index & DEFAULT_INDEX_MASK)) >>>
    0) as EntityId
}

/**
 * Rejects non-numbers without consulting the world. For numbers, tests liveness like entityExists
 * and throws EcsError after disposal.
 */
export function isEntity(world: World, x: unknown): x is EntityId {
  if (typeof x !== 'number') return false
  return entityExists(world, x as EntityId)
}

// --- Lazy loaders to break import cycles ---

export interface ObserversAPI {
  dispatchDestroyObservers(state: WorldState, eid: EntityId): void
}
export function registerObserversAPI(api: ObserversAPI): void {
  shared.hooks.destroyObservers = api
}

export function registerRelationsCleanup(fn: (state: WorldState, eid: EntityId) => void): void {
  shared.hooks.relationsCleanup = fn
}
function cleanupRelationsOnDestroy(state: WorldState, eid: EntityId): void {
  shared.hooks.relationsCleanup?.(state, eid)
}
