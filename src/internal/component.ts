import { forEachSetBit } from './bitmask.js'
import { isAliveInternal } from './entity.js'
import { EcsError } from './errors.js'
import { ids, shared } from './registry.js'
import type {
  AoSComponent,
  ArchetypeState,
  ComponentInfo,
  ComponentInit,
  ComponentLike,
  EntityId,
  FieldInfo,
  SoAColumns,
  SoAComponent,
  SoAFieldDecl,
  SoAFieldType,
  SoASchema,
  TagComponent,
  TypedArrayConstructor,
  World,
  WorldComponentStorage,
  WorldState,
} from './types.js'
import {
  addRow,
  findOrCreateArchetype,
  getOrRegisterComponentBit,
  getWorldState,
  getWritableState,
  removeRow,
  tryGetComponentBit,
  writeEntityMask,
} from './world.js'

// --- Component factories ---

const TYPE_CTOR: Record<string, TypedArrayConstructor> = {
  i8: Int8Array,
  u8: Uint8Array,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  f32: Float32Array,
  f64: Float64Array,
  eid: Uint32Array,
  bool: Uint8Array,
}

// Shared across every loaded copy of the package (see registry.ts).
const componentInfoById = shared.componentInfoById
const componentInfoByKey = shared.componentInfoByKey

// Register a component definition under a fresh id and, when `options.key` is
// given, under that stable serialization key. The key is validated before the
// id counter or either registry is touched.
function registerComponent(
  options: { key?: string } | undefined,
  kind: ComponentInfo['kind'],
  schema: SoASchema | null = null,
  fields: FieldInfo[] = [],
  factory: (() => unknown) | null = null,
): number {
  const key = options?.key
  if (key !== undefined) {
    if (typeof key !== 'string' || key === '') {
      throw new EcsError('aiecsjs: component key must be a non-empty string')
    }
    // Re-running a definition (HMR, editor script reload) with the same kind
    // and field layout returns the existing component; the newest AoS factory
    // wins. A different layout under the same key is a real collision.
    const prev = componentInfoByKey.get(key)
    if (prev) {
      if (
        prev.kind !== kind ||
        prev.fields.length !== fields.length ||
        prev.fields.some(
          (f, i) =>
            f.name !== fields[i]!.name ||
            f.type !== fields[i]!.type ||
            f.vectorLen !== fields[i]!.vectorLen,
        )
      ) {
        throw new EcsError(
          `aiecsjs: component key "${key}" is already defined with a different layout`,
        )
      }
      if (factory) prev.factory = factory
      return prev.id
    }
  }
  const id = ids.component++
  const info: ComponentInfo = { id, key: key ?? null, kind, schema, fields, factory }
  componentInfoById.set(id, info)
  if (key !== undefined) componentInfoByKey.set(key, info)
  return id
}

/**
 * Declare a Structure-of-Arrays component.
 *
 * `options.key` gives the component a stable identity for snapshots: loaders
 * match snapshot data to components by key (by creation-order id when keyless),
 * so a keyed component survives a different definition order in the loading
 * process. The key must be a non-empty string. Defining the same key again with
 * the same kind and field layout (a module re-run by HMR or an editor reload)
 * reuses the component ID. A different layout throws `EcsError`.
 */
export function defineComponent<S extends SoASchema>(
  schema: S,
  options?: { key?: string },
): SoAComponent<S> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new TypeError('aiecsjs: schema must be an object')
  }
  const fields: FieldInfo[] = []
  for (const [name, decl] of Object.entries(schema) as [string, SoAFieldDecl][]) {
    let type: SoAFieldType
    let vectorLen = 1
    if (typeof decl === 'string') {
      type = decl
    } else if (Array.isArray(decl)) {
      const [t, len] = decl
      if (!Number.isInteger(len) || len < 1) {
        throw new TypeError(`aiecsjs: vector length for field "${name}" must be a positive integer`)
      }
      type = t
      vectorLen = len
    } else {
      throw new TypeError(`aiecsjs: invalid field declaration for "${name}"`)
    }
    const ctor = TYPE_CTOR[type]
    if (!ctor) throw new TypeError(`aiecsjs: unknown field type "${type}" for field "${name}"`)
    fields.push({ name, type, vectorLen, ctor })
  }
  return {
    __kind: 'soa',
    __id: registerComponent(options, 'soa', schema, fields),
    __schema: schema,
  }
}

/** Declare a zero-byte tag component. `options.key`: see {@link defineComponent}. */
export function defineTag(options?: { key?: string }): TagComponent {
  return { __kind: 'tag', __id: registerComponent(options, 'tag') }
}

/**
 * Declare an Array-of-Structures component (one JS object per entity).
 * `options.key`: see {@link defineComponent}.
 */
export function defineObjectComponent<T>(
  factory?: () => T,
  options?: { key?: string },
): AoSComponent<T> {
  if (factory !== undefined && typeof factory !== 'function') {
    throw new EcsError('aiecsjs: factory must be a function')
  }
  const fac = factory ?? (() => ({}) as T)
  return {
    __kind: 'aos',
    __id: registerComponent(options, 'aos', null, [], fac),
    __factory: fac,
  }
}

export function getComponentInfo(component: ComponentLike): ComponentInfo {
  const info = componentInfoById.get(component?.__id)
  if (!info)
    throw new EcsError(
      'aiecsjs: component is not registered (call defineComponent/defineTag/defineObjectComponent)',
    )
  return info
}

// --- Component ops on entities ---

function hasBit(state: WorldState, idx: number, bit: number): boolean {
  const word = idx * state.options.maskWordCount + (bit >>> 5)
  return ((state.entityMask[word] ?? 0) & (1 << (bit & 31))) !== 0
}

/**
 * New and recycled slots start with zeroed SoA fields or AoS factory defaults before initial
 * values are applied. Adding again overwrites only supplied fields without firing onAdd or onSet.
 * An ID already dead on entry, a disposed or read-only world, an unknown component or a nullish
 * factory result throws EcsError. An AoS factory should not destroy entities or reset the world.
 * A reset or a dead target silently cancels the add without onAdd or query notifications,
 * also via setComponent or flush(). Reusing the same ID without a reset still transfers the add
 * to the new entity.
 */
export function addComponent<C extends ComponentLike>(
  world: World,
  eid: EntityId,
  component: C,
  initial?: ComponentInit<C>,
): void {
  const state = getWritableState(world)
  if (!isAliveInternal(state, eid)) {
    throw new EcsError(`aiecsjs: addComponent on dead entity ${eid}`)
  }
  const info = getComponentInfo(component)
  const bit = getOrRegisterComponentBit(state, info)

  // Unpack to raw index for sparse-array lookups
  const idx = (eid as number) & state.options.indexMask
  let present = hasBit(state, idx, bit)
  // Build the AoS instance before the structural change, so a factory that
  // throws or returns nothing leaves the entity untouched.
  if (!present && info.kind === 'aos') {
    const epoch = state.epoch
    // defineObjectComponent always stores a factory for an AoS component.
    const inst = info.factory!()
    // A nullish factory result is rejected: the slot would read as absent
    // and a later write of initial data would crash.
    if (inst == null) throw new EcsError('aiecsjs: factory result must not be null or undefined')
    // The factory may have recycled the slot, added this component or moved
    // the entity. A reset can reuse the packed ID in a new epoch.
    if (epoch !== state.epoch || !isAliveInternal(state, eid)) return
    present = hasBit(state, idx, bit)
    if (!present) state.componentStorageByBit[bit]!.aos![idx] = inst
  }
  if (present) {
    writeInitial(state, idx, info, bit, initial)
    return
  }
  const prev = state.archetypes[state.entityArchetype[idx]!]!
  const newMask = migrateEntity(state, eid, idx, prev, bit)

  writeInitial(state, idx, info, bit, initial)

  notifyMaskChange(state, eid, bit, prev.mask, newMask)
  shared.hooks.observerDispatch?.fireAdd(state, eid, bit, prev.mask, newMask)
}

/**
 * Ignores dead IDs and absent components. `onRemove` runs before SoA values are zeroed or
 * the AoS object is released. If `onRemove` resets the world, the removal stops there and leaves
 * replacement entities alone. Disposed or read-only worlds and unknown components on live entities
 * throw EcsError.
 */
export function removeComponent<C extends ComponentLike>(
  world: World,
  eid: EntityId,
  component: C,
): void {
  const state = getWritableState(world)
  if (!isAliveInternal(state, eid)) return
  const info = getComponentInfo(component)
  const bit = tryGetComponentBit(state, info)
  if (bit === undefined) return
  const idx = eid & state.options.indexMask
  if (!hasBit(state, idx, bit)) return

  // Component-level onRemove fires BEFORE the mask write, while the component
  // is still attached, so handlers can read the outgoing value with
  // getComponent — the same guarantee destroyEntity gives. The `removing` key
  // makes a nested removeComponent of this same component a no-op (the outer
  // call finishes the removal) instead of re-firing onRemove forever.
  const key = idx * state.options.maxComponents + bit
  if (state.removing.has(key)) return
  state.removing.add(key)
  let owned: boolean
  try {
    shared.hooks.observerDispatch?.fireRemove(state, eid, bit)
  } finally {
    // resetWorld clears the set, so a missing entry means a handler wiped this
    // slot and the ID may now belong to a replacement entity.
    owned = state.removing.delete(key)
  }
  // A handler may have destroyed the entity (destroy already tore the
  // component down) or otherwise dropped the component.
  if (!owned || !isAliveInternal(state, eid)) return
  if (!hasBit(state, idx, bit)) return
  const prev = state.archetypes[state.entityArchetype[idx]!]!

  // Write the new mask BEFORE firing query observers so they see the
  // post-removal state (and thus correctly detect "entity left this query").
  const newMask = migrateEntity(state, eid, idx, prev, bit)

  // Clear the storage and record the reactive exit BEFORE the query observers
  // run: a 'remove' observer that re-adds the component must keep its data
  // and its enter. The component-level onRemove above already read the value.
  const storage = state.componentStorageByBit[bit]
  if (storage?.kind === 'soa' && storage.soa) {
    clearSoAEntity(storage.soa, info.fields, idx)
  } else if (storage?.kind === 'aos' && storage.aos) {
    storage.aos[idx] = undefined
  }

  notifyMaskChange(state, eid, bit, prev.mask, newMask)
  shared.hooks.observerDispatch?.fireRemoveQuery(state, eid, prev.mask, newMask)
}

/**
 * Returns false for a dead ID or missing component. Throws EcsError for a disposed world or an
 * unknown component on a live entity.
 */
export function hasComponent<C extends ComponentLike>(
  world: World,
  eid: EntityId,
  component: C,
): boolean {
  const state = getWorldState(world)
  if (!isAliveInternal(state, eid)) return false
  const info = getComponentInfo(component)
  const bit = tryGetComponentBit(state, info)
  if (bit === undefined) return false
  return hasBit(state, eid & state.options.indexMask, bit)
}

/**
 * Returns the whole SoA columns object, the entity's mutable AoS object or true for a tag.
 * Dead IDs and absent components yield undefined. A disposed world or an unknown component
 * on a live entity throws EcsError.
 *
 * @example
 * // Cast the unknown result and use a slot index (default layout).
 * const pos = getComponent(world, e, Position) as SoAColumns | undefined
 * const x = pos?.x?.[getEntityIndex(e)]
 * // For custom layouts, use forEachEntityIndexed to obtain the slot.
 */
export function getComponent<C extends ComponentLike>(
  world: World,
  eid: EntityId,
  component: C,
): unknown {
  const state = getWorldState(world)
  if (!isAliveInternal(state, eid)) return undefined
  const info = getComponentInfo(component)
  const bit = tryGetComponentBit(state, info)
  if (bit === undefined) return undefined
  if (!hasBit(state, eid & state.options.indexMask, bit)) return undefined
  const storage = state.componentStorageByBit[bit]
  if (!storage) return undefined
  if (storage.kind === 'soa') return storage.soa
  if (storage.kind === 'aos') {
    const idx = (eid as number) & state.options.indexMask
    return storage.aos?.[idx]
  }
  return true // tag
}

/**
 * Adds a missing component with onAdd, otherwise patches supplied fields and fires onSet with the
 * supplied value. Dead IDs, disposed or read-only worlds and unknown components throw EcsError.
 */
export function setComponent<C extends ComponentLike, V>(
  world: World,
  eid: EntityId,
  component: C,
  value: V,
): void {
  const state = getWritableState(world)
  if (!isAliveInternal(state, eid))
    throw new EcsError(`aiecsjs: setComponent on dead entity ${eid}`)
  const info = getComponentInfo(component)
  const bit = tryGetComponentBit(state, info)
  if (bit === undefined || !hasBit(state, eid & state.options.indexMask, bit)) {
    // Adding via set
    addComponent(world, eid, component, value as ComponentInit<C>)
    return
  }
  writeInitial(state, (eid as number) & state.options.indexMask, info, bit, value)
  shared.hooks.observerDispatch?.fireSet(state, eid, bit, value)
}

// --- Internals ---

// Write `initial` into the component storage of slot `idx` (`bit` is the
// component's registered bit in this world).
function writeInitial(
  state: WorldState,
  idx: number,
  info: ComponentInfo,
  bit: number,
  initial: unknown,
): void {
  const storage = state.componentStorageByBit[bit]
  if (info.kind === 'soa' && storage?.soa) {
    if (initial == null) return
    const obj = initial as Record<string, unknown>
    for (const f of info.fields) {
      if (!(f.name in obj)) continue
      const col = storage.soa[f.name]
      if (!col) continue
      const val = obj[f.name]
      if (f.vectorLen === 1) {
        col[idx] = Number(val)
      } else if (Array.isArray(val) || ArrayBuffer.isView(val)) {
        const base = idx * f.vectorLen
        const arr = val as ArrayLike<number>
        for (let i = 0; i < f.vectorLen; i++) col[base + i] = Number(arr[i] ?? 0)
      }
    }
  } else if (info.kind === 'aos') {
    const inst = storage!.aos![idx]
    if (initial && typeof initial === 'object') {
      // SECURITY: do NOT use `Object.assign(inst, initial)` here. When `initial`
      // comes from `JSON.parse(untrustedBytes)` — e.g. via `fromJSON`,
      // `deserializeWorld`, or app code piping a bridge payload — the parsed
      // object can carry an OWN `__proto__` property, and `Object.assign` uses
      // [[Set]] semantics which would trigger the proto setter and clobber the
      // instance's prototype chain. Explicit own-key copy with a deny-list
      // closes the prototype-pollution path.
      const src = initial as Record<string, unknown>
      const target = inst as Record<string, unknown>
      for (const key of Object.keys(src)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
        target[key] = src[key]
      }
    }
  }
  // tag: nothing
}

function clearSoAEntity(soa: SoAColumns, fields: FieldInfo[], eid: number): void {
  for (const f of fields) {
    const col = soa[f.name]
    if (!col) continue
    if (f.vectorLen === 1) {
      col[eid] = 0
    } else {
      const base = eid * f.vectorLen
      for (let i = 0; i < f.vectorLen; i++) col[base + i] = 0
    }
  }
}

// Clear every component-storage slot that the entity currently owns.
// Walks the entity's mask; for each set bit, zeroes the SoA columns or
// undefines the AoS slot at the entity index. Tag storages are bit-only.
// Caller (e.g. destroyEntity) is expected to clear the mask separately.
export function clearAllEntityStorages(state: WorldState, eid: EntityId): void {
  const wordCount = state.options.maskWordCount
  const idx = (eid as number) & state.options.indexMask
  const base = idx * wordCount
  forEachSetBit(state.entityMask, base, wordCount, (bit) => {
    const storage = state.componentStorageByBit[bit]
    const info = state.componentInfoByBit[bit]
    if (storage?.kind === 'soa' && storage.soa && info) {
      clearSoAEntity(storage.soa, info.fields, idx)
    } else if (storage?.kind === 'aos' && storage.aos) {
      storage.aos[idx] = undefined
    }
  })
}

function migrateEntity(
  state: WorldState,
  packedEid: number,
  idx: number,
  prev: ArchetypeState,
  bit: number,
): Uint32Array {
  // Membership was checked before migration, so the source bit determines
  // the direction. Archetype masks stay immutable across nested dispatches.
  if (!prev.edges) prev.edges = new Map<number, ArchetypeState>()
  const edges = prev.edges
  let destArch = edges.get(bit)
  if (!destArch) {
    const mask = prev.mask.slice()
    mask[bit >>> 5] = mask[bit >>> 5]! ^ (1 << (bit & 31))
    destArch = findOrCreateArchetype(state, mask)
    edges.set(bit, destArch)
  }

  if (destArch !== prev) {
    // Swap-pop from src, append to dest (rows are keyed by packed eid)
    removeRow(prev, packedEid)
    addRow(destArch, packedEid)
    state.entityArchetype[idx] = destArch.id
  }

  writeEntityMask(state, packedEid, destArch.mask)
  return destArch.mask
}

// --- Observer dispatch (lazy-bound) ---

export interface ObserversDispatchAPI {
  fireAdd(state: WorldState, eid: EntityId, bit: number, prev: Uint32Array, next: Uint32Array): void
  fireRemove(state: WorldState, eid: EntityId, bit: number): void
  fireRemoveQuery(state: WorldState, eid: EntityId, prev: Uint32Array, next: Uint32Array): void
  fireSet(state: WorldState, eid: EntityId, bit: number, value: unknown): void
}
export type MaskChangeFn = (
  state: WorldState,
  eid: EntityId,
  bit: number,
  prev: Uint32Array,
  next: Uint32Array,
  destroyed?: Set<number>,
) => void
export function registerMaskChangeDispatch(fn: MaskChangeFn): void {
  shared.hooks.maskChange = fn
}
function notifyMaskChange(
  state: WorldState,
  eid: number,
  bit: number,
  prev: Uint32Array,
  next: Uint32Array,
): void {
  shared.hooks.maskChange?.(state, eid as EntityId, bit, prev, next)
}

// Fire the reactive exit notification for an entity being destroyed.
// destroyEntity clears the entity's mask wholesale rather than removing
// components one-by-one, so it never reaches removeComponent's
// `notifyMaskChange` call — leaving exitQuery buffers empty on destroy while a
// component-by-component teardown would have populated them (asymmetric with
// observe(q,'remove')). We report the destroy here.
//
// CORRECTNESS: every call compares the whole pre-destroy mask with the empty
// mask, never an intermediate one, and passes one shared `destroyed` set, so
// each query is judged once (by id) across the entity's bits: it records one
// exit if it matched before the destroy, and never an enter. Replaying the
// removals bit by bit made a `none`-term query match an intermediate mask and
// record an enter for an entity that never matched it.
//
// SNAPSHOT DISCIPLINE: `prevMask` is the immutable archetype mask captured after destroy's
// teardown handlers ran (their own add/removeComponent calls already recorded
// those transitions). We only read it.
export function dispatchDestroyMaskChange(
  state: WorldState,
  eid: EntityId,
  prevMask: Uint32Array,
): void {
  const empty = state.archetypes[0]!.mask
  const destroyed = new Set<number>()
  forEachSetBit(prevMask, 0, prevMask.length, (bit) => {
    shared.hooks.maskChange?.(state, eid, bit, prevMask, empty, destroyed)
  })
}
export function registerObserverDispatch(api: ObserversDispatchAPI): void {
  shared.hooks.observerDispatch = api
}

// --- Helper for serialize/worker ---

export function getComponentByInternalId(id: number): ComponentInfo | undefined {
  return componentInfoById.get(id)
}

export function _resetComponentRegistry_FOR_TESTS_ONLY(): void {
  componentInfoById.clear()
  componentInfoByKey.clear()
  ids.component = 1
}
