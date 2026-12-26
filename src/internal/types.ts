// Shared type definitions for aiecsjs internals.
// Public-facing types are re-exported from src/index.ts.

/**
 * Packed slot and generation, local to a world. Use an EntityRef to detect resets or a different
 * world.
 */
export type EntityId = number & { readonly __brand: 'EntityId' }

/**
 * Field codes for defineComponent. The suffix gives the bit width for signed integers (i),
 * unsigned integers (u) and floats (f).
 */
export const Types = {
  i8: 'i8',
  u8: 'u8',
  i16: 'i16',
  u16: 'u16',
  i32: 'i32',
  u32: 'u32',
  f32: 'f32',
  f64: 'f64',
  eid: 'eid',
  bool: 'bool',
} as const

/**
 * Selects the column's typed array. The eid and bool codes use Uint32Array and Uint8Array
 * respectively.
 */
export type SoAFieldType =
  | 'i8'
  | 'u8'
  | 'i16'
  | 'u16'
  | 'i32'
  | 'u32'
  | 'f32'
  | 'f64'
  | 'eid'
  | 'bool'

/** A scalar or a pair of field type and positive integer length. Length one behaves as a scalar. */
export type SoAFieldDecl = SoAFieldType | readonly [SoAFieldType, number]
/** Each field gets a separate column. Field order matters when reusing a component key. */
export type SoASchema = Readonly<Record<string, SoAFieldDecl>>

/** A handle for numeric fields stored in per-world typed arrays. */
export interface SoAComponent<S extends SoASchema = SoASchema> {
  readonly __kind: 'soa'
  readonly __id: number
  readonly __schema: S
}

/** The factory runs on first attachment and again after removal and reattachment. */
export interface AoSComponent<T = unknown> {
  readonly __kind: 'aos'
  readonly __id: number
  readonly __factory: () => T
}

/** Records membership without storing a value. */
export interface TagComponent {
  readonly __kind: 'tag'
  readonly __id: number
}

/** A component definition shared across worlds, each with its own storage. */
export type ComponentLike = SoAComponent<any> | AoSComponent<any> | TagComponent

export type ColumnArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array

/**
 * Mutable columns shared by all entities with this component in a world. Growth replaces the
 * arrays in this object, so read them again after capacity changes.
 */
export interface SoAColumns {
  /**
   * Use the slot index i for scalars. A vector such as `[Types.f32, 3]` occupies three consecutive
   * elements starting at `i * 3`.
   */
  [field: string]: ColumnArray
}

/**
 * Describes a present component. Check for absence before casting the result of `getComponent`.
 * Query callbacks receive the entire AoS array instead of a single object.
 */
export type ComponentView<C extends ComponentLike> =
  C extends SoAComponent<infer _S>
    ? SoAColumns
    : C extends AoSComponent<infer T>
      ? T | undefined
      : C extends TagComponent
        ? boolean
        : never

/**
 * Omitted fields keep their previous values or defaults. A supplied vector is truncated or padded
 * with zeros to its declared length.
 */
export type ComponentInit<C extends ComponentLike> =
  C extends SoAComponent<infer _S>
    ? Record<string, unknown>
    : C extends AoSComponent<infer T>
      ? Partial<T>
      : undefined

/** All three filters apply together. Empty or omitted lists impose no restriction. */
export interface QueryDescriptor {
  /**
   * Require every listed component. These supply the first component arguments in declaration
   * order.
   */
  all?: ComponentLike[]
  /**
   * Require at least one if non-empty. Views follow `all` in list order. Use `hasComponent`
   * to check individual membership.
   */
  any?: ComponentLike[]
  /** Exclude entities with any listed component. These supply no callback arguments. */
  none?: ComponentLike[]
}

/** Reusable across worlds. Each world resolves its own masks and holds its own reactive buffers. */
export interface Query {
  /** Shared by queries that differ only in component order, which also share reactive events. */
  readonly id: number
  /** Always empty. The resolved masks are private to each world. */
  readonly mask: ReadonlyArray<number>
}

/** Snapshot of a group of entities with exactly the same components. */
export interface Archetype {
  /** World-local identifier, with zero for the group without components. */
  readonly id: number
  /** Copy of the component bits in 32-bit words, using this world's registration order. */
  readonly mask: ReadonlyArray<number>
  /** Row count when queried, possibly zero. */
  readonly size: number
}

/**
 * Capacity and bit counts must be integers. Invalid bit widths or a combined width above 32 throw
 * EcsError.
 */
export interface WorldOptions {
  /**
   * Allocated slots including reserved slot zero. Defaults to 1024, clamped to 1 through
   * 2^indexBits.
   */
  initialCapacity?: number
  /**
   * Slot limit including slot zero, default 1,000,000, clamped between initialCapacity and
   * 2^indexBits. At `maxEntities - 1` live entities, `createEntity` throws `EcsError`.
   */
  maxEntities?: number
  /** Low bits used for the slot index, from 1 to 24 (default 24). */
  indexBits?: number
  /**
   * Generation width from 0 to 16 bits (default 8). IDs repeat after 2^generationBits slot reuses,
   * immediately at zero.
   */
  generationBits?: number
  /**
   * RESERVED / UNIMPLEMENTED (0.x). Setting this has **no effect** today: the
   * world always allocates its own column storage and never reads or writes a
   * caller-supplied SAB. The 0.x Worker handoff is a snapshot-copy transport —
   * post `transferableSnapshot(world)` and rebuild via `adoptSnapshot` from
   * `aiecsjs/worker`; do not pre-allocate a SAB here. The field is kept so the
   * shape is forward-compatible with the true shared-column backing targeted
   * for 0.3+ (see STABILITY.md, `aiecsjs/worker`).
   */
  buffer?: SharedArrayBuffer
  /** RESERVED / UNIMPLEMENTED (0.x). Paired with {@link WorldOptions.buffer}; no effect today. */
  bufferByteOffset?: number
}

/**
 * Handle to registered ECS state. Operations that resolve this state throw EcsError after
 * disposal.
 */
export interface World {
  /** Registry identifier retained across resets. */
  readonly id: number
  /** Current allocated slots including slot zero. This grows as needed and survives reset. */
  readonly capacity: number
  /** Package version at world creation. */
  readonly version: string
}

/** In a pipe, the returned world feeds the next system with the same context. */
export type System<W extends World = World, Ctx = unknown> = (world: W, ctx: Ctx) => W

// --- Internal-only types ---

export interface ResolvedWorldOptions {
  initialCapacity: number
  maxEntities: number
  indexBits: number
  generationBits: number
  indexMask: number
  generationMask: number
  maxComponents: number
  maskWordCount: number
  buffer: SharedArrayBuffer | null
  bufferByteOffset: number
}

export interface FieldInfo {
  name: string
  type: SoAFieldType
  vectorLen: number // 1 for scalar
  ctor: TypedArrayConstructor
}

export type TypedArrayConstructor =
  | Int8ArrayConstructor
  | Uint8ArrayConstructor
  | Int16ArrayConstructor
  | Uint16ArrayConstructor
  | Int32ArrayConstructor
  | Uint32ArrayConstructor
  | Float32ArrayConstructor
  | Float64ArrayConstructor

export interface ComponentInfo {
  id: number
  // Stable serialization key from `defineComponent(..., { key })`; null when keyless.
  key: string | null
  kind: 'soa' | 'aos' | 'tag'
  schema: SoASchema | null
  fields: FieldInfo[]
  factory: (() => unknown) | null
}

export interface WorldComponentStorage {
  // For each component bit in this world: storage backed by a column map (SoA), object array (AoS), or null (tag)
  kind: 'soa' | 'aos' | 'tag'
  componentId: number
  bit: number
  // SoA: field name → TypedArray of size `worldCapacity`
  soa?: SoAColumns
  // AoS: per-entity object array, sparse, indexed by eid; undefined for unowned
  aos?: (unknown | undefined)[]
}

export interface ArchetypeState {
  edges?: Map<number, ArchetypeState>
  id: number
  mask: Uint32Array
  size: number
  capacity: number
  entities: Uint32Array // packed eids in row order
  entityRow: Map<number, number> // eid → row (small archetype-local lookup)
}

export interface QueryInternal extends Query {
  id: number
  all: number[]
  any: number[]
  none: number[]
  // Cache of column references per matched archetype (per query-call)
  columnViewCache: ComponentLike[] // the requested components in their declared order
  reactiveKind: 'normal' | 'enter' | 'exit'
  sourceQueryId: number // -1 for normal
  sourceQuery: QueryInternal | null // back-ref for reactive registration
}

// Per-world resolved bitmasks for a query. Component bits are assigned per
// world, so the masks must live in WorldState — keeping them on the shared
// QueryInternal would silently cross-contaminate worlds whose component
// registration order differs.
export interface QueryMaskBundle {
  withMask: Uint32Array
  anyMask: Uint32Array
  noneMask: Uint32Array
  anyHasBits: boolean
}

export interface ReactiveBuffer {
  entered: number[]
  exited: number[]
}

/** Query observers report entry, exit or a `setComponent` write to a matching component. */
export type ObserverEvent = 'add' | 'remove' | 'set'

export interface ObserverEntry {
  event: ObserverEvent
  componentBit: number // -1 means "any component" (used by query observe)
  queryId: number // -1 means component-only
  handler: (eid: EntityId, value?: unknown) => void
  unsubscribe?: () => void // saved for signal-bound entries so disposal detaches the listener
}

export interface CommandBufferState {
  world: WorldState
  ops: CommandOp[]
  nextPlaceholder: number
  flushing: boolean
}

// `epoch` is the world's reset counter when the command was queued.
export type CommandOp = { epoch: number } & (
  | { kind: 'create'; placeholder: number }
  | { kind: 'add'; eid: EntityId; component: ComponentLike; initial?: unknown }
  | { kind: 'remove'; eid: EntityId; component: ComponentLike }
  | { kind: 'destroy'; eid: EntityId }
)

/**
 * Defers structural changes until `flush`, so iteration can finish before entities move.
 * If a command throws, prior changes stand and the rest of that round is discarded.
 * Commands queued during that round remain pending.
 * `resetWorld` cancels every command queued before it, because entity IDs are reused.
 */
export interface CommandBuffer {
  /** Holds `initial` by reference. Adding to a dead entity throws `EcsError` at flush. */
  add<C extends ComponentLike>(eid: EntityId, component: C, initial?: ComponentInit<C>): void
  /** Queues removal, ignoring dead entities and absent components at flush. */
  remove<C extends ComponentLike>(eid: EntityId, component: C): void
  /** Runs after all adds and removes in this round, ignoring entities already dead. */
  destroy(eid: EntityId): void
  /**
   * Returns a negative placeholder for the entity queued for creation.
   * Use it only as an entity argument in this buffer until the flush that creates it ends.
   */
  create(): EntityId
}

export interface WorldMeta {
  magic: number
  formatVersion: number
  aiecsjsVersion: string
  indexBits: number
  generationBits: number
  maxComponents: number
  maskWordCount: number
  capacity: number
  componentSchemas: Array<{ id: number; kind: 'soa' | 'aos' | 'tag'; schema: SoASchema | null }>
}

/** Send this whole object to a worker for `adoptSnapshot` to rebuild an independent world. */
export interface TransferableSnapshot {
  // Union, not bare SharedArrayBuffer: in a non-cross-origin-isolated environment
  // `SharedArrayBuffer` is undefined, so transferableSnapshot falls back to a
  // plain ArrayBuffer (worker.ts). Declaring the honest union lets consumers
  // branch on `instanceof SharedArrayBuffer` instead of trusting a type that
  // would otherwise lie. Experimental subpath — the union is allowed to land in 0.x.
  /** Snapshot bytes in a fresh SharedArrayBuffer when available, otherwise an ArrayBuffer. */
  buffer: SharedArrayBuffer | ArrayBuffer
  /** Source layout and schemas. `adoptSnapshot` checks the magic number and format version. */
  meta: WorldMeta
}

/** Filters component data for binary snapshots and deltas without filtering entities. */
export interface SerializeOptions {
  /** Defaults to all components. An empty list saves no component data. */
  components?: ComponentLike[]
}

/** Full snapshot loaders resolve components before applying any filter. */
export interface DeserializeOptions {
  /** Local component handles to restore. Defaults to all resolved components. */
  components?: ComponentLike[]
  /**
   * `'throw'` (default) rejects a snapshot whose format version is not 2 —
   * including every 0.5.x snapshot — with `EcsError`. `'best-effort'` loads it
   * anyway; a snapshot without a format 2 component table is then resolved by
   * creation-order id with a `kind` check only (0.5.x behaviour).
   */
  onUnknownVersion?: 'throw' | 'best-effort'
  /**
   * Unknown components in format 2 raise `EcsError` by default (`'throw'`).
   * Use `'skip'` to omit their data. Legacy best-effort loads always skip unknown ids.
   */
  onUnknownComponent?: 'throw' | 'skip'
}

/** A copy of live entities and their components. Relations are omitted. */
export interface WorldSnapshot {
  /** Snapshot format; 0.6.0 writes 2. 0.5.x snapshots have no `formatVersion`. */
  formatVersion: 2
  /** Package version of the source world. */
  version: string
  /** Allocated slots including slot zero. Full restores clamp this starting capacity. */
  capacity: number
  // Source world layout / limits. Absent in snapshots from older versions, in
  // which case the restored world uses the createWorld defaults.
  /** Source slot limit including reserved slot zero. */
  maxEntities?: number
  /** Bits reserved for the slot index in restored ids. */
  indexBits?: number
  /** Bits reserved for the generation counter, which starts at zero on full restore. */
  generationBits?: number
  /**
   * One entry per component referenced by `entities`: the source process's
   * component `id`, its stable `key` (null when keyless), its `kind`, and for
   * SoA its fields in declaration order. A loader resolves each entry by `key`
   * (by `id` when keyless) and rejects a kind or field mismatch.
   */
  components: Array<{
    id: number
    key: string | null
    kind: 'soa' | 'aos' | 'tag'
    fields: Array<{ name: string; type: SoAFieldType; vectorLen: number }> | null
  }>
  /**
   * Live entities in slot order, including those without components. Each `eid` is a raw slot
   * index. Full restores assign fresh ids without remapping ids inside component data.
   */
  entities: Array<{
    eid: number
    components: Array<{
      kind: 'soa' | 'aos' | 'tag'
      id: number
      data: unknown
    }>
  }>
}

/** Tracks changes by slot between captures of one source world. */
export interface DeltaSerializer {
  /**
   * Returns a full binary snapshot first. Later captures include only new slots and slots
   * whose selected components serialise differently. A disposed source raises `EcsError`.
   */
  capture(): Uint8Array
  /**
   * Adds or updates entities and components at the source slots, skipping invalid or
   * out-of-range slots. Removals never propagate. Incompatible snapshots and read-only
   * or disposed targets raise `EcsError`.
   */
  apply(world: World, delta: Uint8Array): void
  /** Clears the comparison baseline so the next capture is full. */
  reset(): void
}

/**
 * A directed edge type with optional payloads of type `T`. Each world stores its own edges.
 * Destroying a target drops incoming edges and leaves their sources alive.
 */
export interface Relation<T = void> {
  readonly __kind: 'relation'
  readonly __id: number
  readonly __exclusive: boolean
  readonly __hasData: boolean
}

export interface RelationStorage {
  rel: Relation<unknown>
  exclusive: Int32Array | null // [srcEid] → tgtEid; -1 means none
  // Reverse index for exclusive relations: tgtEid → set of srcEids currently
  // pointing at it. Lets destroy cleanup clear incoming edges in O(incoming)
  // instead of scanning the whole `exclusive` capacity. null for non-exclusive
  // storage. Kept in lockstep with every write to `exclusive`.
  incoming: Map<number, Set<number>> | null
  outgoing: Map<number, number[]> // srcEid → tgtEid[]
  data: Map<number, Map<number, unknown>> // srcEid → (tgtEid → data); nested to stay correct across capacity growth
}

export interface WorldState {
  // --- public view ---
  readonly id: number
  capacity: number
  readonly version: string

  // --- options ---
  options: ResolvedWorldOptions

  // --- entity allocation ---
  epoch: number // entity population since the last reset
  size: number // alive count
  nextFreshIndex: number // never-used index
  freeList: number[] // recycled indices
  generations: Uint8Array | Uint16Array // [eid] → version
  destroyed: boolean
  destroying: Set<number> // packed eids mid-destroyEntity (reentrancy guard)
  removing: Set<number> // idx * maxComponents + bit mid-removeComponent dispatch
  visitStamp: Uint32Array // [idx] → last forEachEntity pass that visited it (lazy)
  visitEpoch: number // current forEachEntity pass stamp

  // --- component registry (per-world) ---
  componentBitFor: Map<number, number> // global component id → bit pos in this world
  componentInfoByBit: (ComponentInfo | null)[] // bit pos → ComponentInfo
  componentStorageByBit: (WorldComponentStorage | null)[]
  nextComponentBit: number

  // --- sparse entity state ---
  entityArchetype: Uint32Array // [eid] → archetype id (0 = unattached)
  // entityMask flattened: word w of mask of eid is at entityMask[eid * maskWordCount + w]
  entityMask: Uint32Array

  // --- archetype registry ---
  archetypes: ArchetypeState[]
  archetypeByMaskHash: Map<string, number>
  queryVersion: number

  // --- query cache ---
  queries: QueryInternal[] // by id
  queryMasks: Map<number, QueryMaskBundle> // queryId → per-world resolved bitmasks
  queryArchetypeCache: (number[] | null)[]
  queryArchetypeStamp: number[]
  bitToQueries: Map<number, Set<number>> // bit → queryIds that mention this bit

  // --- reactive query state ---
  reactiveBuffers: Map<number, ReactiveBuffer> // queryId → { entered, exited }

  // --- observers ---
  observers: ObserverEntry[]

  // --- relations ---
  relationStorage: Map<number, RelationStorage> // relation id → storage

  // --- worker / SAB ---
  sab: SharedArrayBuffer | null
  readOnly: boolean
}
