# Stability Contract

aiecsjs keeps the root ECS surface stable and treats subpaths as explicit public modules.

## What 1.0 covers

From 1.0.0, every surface marked Stable or Stable utility below, and the behaviour this file documents for it, follows semantic versioning: removing or changing it incompatibly needs a new major version. The known behaviours marked "Kept as the 1.0 behaviour" in the repository's `REVIEW.md` are included. Where one of them differs from a general rule below, `REVIEW.md` describes the exception.

Two parts stay experimental and are outside that promise. A minor release may change them, and the changelog will say so:

- everything exported by `aiecsjs/worker`;
- `createDeltaSerializer` and its `DeltaSerializer` type in `aiecsjs/serialize`.

## Stable Surface

| Surface | Status | Notes |
| --- | --- | --- |
| `aiecsjs` root | Stable | World/entity/component/query/system helpers, `Types`, refs, `VERSION`, `EcsError`. |
| `aiecsjs/loop` | Stable utility | Loop helper only (`Loop` and `LoopOptions` types); scheduler policy remains app-owned. |
| `aiecsjs/commands` | Stable utility | `CommandBuffer` for deferred structural mutations. |
| `aiecsjs/observers` | Stable utility | Add/remove/set observer helpers and the `ObserverEvent` / `ObserverOptions` types. |
| `aiecsjs/serialize` | Stable utility | Binary and JSON snapshots with capacity clamps; format 2; keyed components; mismatch rejected. Types include `SerializeOptions`, `DeserializeOptions` and `WorldSnapshot`; `createDeltaSerializer` and its `DeltaSerializer` type are experimental. |
| `aiecsjs/worker` | Experimental | Environment-dependent SAB/transfer helpers and the `TransferableSnapshot` type. |
| `aiecsjs/relations` | Stable | `Relation<T>` and `ChildOf`; `addRelation` throws `EcsError` for a dead source or target, mirroring `addComponent`; destroy cleanup cost remains documented. |
| `aiecsjs/internal/*` | Private | No compatibility guarantee. |

## Behavioral Contract

- Re-entrancy (ai*js rule for pure fan-out emitters): observer dispatch (`onAdd`, `onRemove`, `onSet`, `observe`) is synchronous and depth-first. A structural change made inside a handler, with its own notifications, runs to completion before the outer dispatch resumes; the outer dispatch keeps iterating its pre-taken snapshot and skips observers removed meanwhile; nested dispatch is never rejected or queued. aiecsjs has no `once` observers.
- Structural changes are applied at once, never queued. A handler that destroys the entity being destroyed, or removes the component being removed by `removeComponent`, makes the nested call a no-op and the outer call finishes. The exception is `removeComponent` inside an `onRemove` handler that `destroyEntity` triggered: it sends a second removal callback for that component. `flush()` on a buffer that is already flushing returns immediately. Commands queued during a round run in the next round of the same flush. Each round creates entities first, adds and removes components in queue order, then destroys entities. `resetWorld` ends work that started before it: an outer `destroyEntity` or `removeComponent` stops after the handler returns, and `flush()` skips every command queued before the reset. Commands queued after the reset run, but a placeholder created before it throws `EcsError`.
- Misuse throws `EcsError` (message `aiecsjs: <subject> must be <constraint>` or `aiecsjs: <operation> on dead entity <eid>`) before that call changes anything (a command buffer `flush()` that fails keeps the commands already applied): a non-integer `initialCapacity` / `maxEntities` / `indexBits` / `generationBits`; a component `key` that is empty, is not a string or was registered with a different kind or SoA field layout; a non-function observer handler, `forEachEntity` / `forEachEntityIndexed` / `withCommandBuffer` callback, `pipe` system or AoS factory; an AoS factory that returns `null` / `undefined`; a value that is not a relation handle; a missing world or component handle.
- `addComponent` throws `EcsError` if the entity is dead on entry. After an AoS factory returns a valid object, a changed world epoch or a dead id cancels the add without an error, the component or any `onAdd` or query notification. This includes `resetWorld` followed by recreation with the same packed id. The same holds for `setComponent` on a missing component and for an add run by `flush()`. Each later add checks its own target on entry. A dead id throws and drops the rest of the round. Within one epoch, a replacement with the same packed id still receives the add and its notifications. This takes a reused slot with `generationBits: 0` or `2^generationBits` recycles of the slot.
- Redefining a component with the same key, kind and field layout reuses its component ID. For an AoS component, subsequent instances use the latest factory.
- `defineComponent` field-declaration errors throw `TypeError`. At runtime, query functions accept a Query or a component array and throw `TypeError` for other inputs. `aiecsjs/loop` exports no error class: `createLoop` throws `TypeError` for a missing options object or a non-function `onUpdate` / `onRender` and `RangeError` for a `fixed` that is not a finite number > 0 or a `maxSubSteps` that is not a finite number >= 1.
- A read-only world (`attachWorld(buffer, { readOnly: true })`) rejects every mutator with `EcsError`: `createEntity`, `destroyEntity`, `addComponent`, `removeComponent`, `setComponent`, `resetWorld`, `addRelation`, `removeRelation` and delta `apply()`.
- `addRelation` throws `EcsError` for a dead source or target; `removeRelation` is lenient. `destroyEntity` and `resetWorld` drop the edges of the entities they remove, so relation storage never holds an edge for a dead entity.
- Snapshots are format 2: `toJSON`, `serializeWorld` and delta `capture()` write `formatVersion: 2` and a table of every referenced component (`id`, `key`, `kind`, SoA `fields`). `fromJSON`, `deserializeWorld`, delta `apply()`, `adoptSnapshot` and `attachWorld` resolve every component (by `key`, by `id` when keyless) before they create or write anything. A component kind or SoA-field mismatch throws `EcsError`. Avoid `:` and `,` in SoA field names: the comparison joins names and types with them, so two different layouts can compare equal. Full snapshot loaders accept `onUnknownComponent: 'skip'` to omit unknown components and `onUnknownVersion: 'best-effort'` to load older formats by ID with a kind check. Both default to throwing `EcsError`. Delta `apply()` always uses strict resolution. It updates or adds data at the source slots. Removing a component or destroying an entity on the source leaves it in the replica. The binary form (`serializeWorld`, delta `capture()`, `transferableSnapshot`) writes a non-finite SoA value (scalar field or vector element) as the string `"Infinity"`, `"-Infinity"` or `"NaN"` and loads it back as that number; `toJSON` keeps plain numbers, and the binary form writes AoS data as plain JSON, so a non-finite number inside it becomes `null`.

## Behavioral Boundaries

- Entity ids are generational numeric ids. Use refs (`refOf`, `deref`, `aliveRef`) when storing ids across time. `EntityRef.epoch` is a required readonly number. It starts at 0 for a new world and increments on each `resetWorld`, invalidating earlier refs. Within one epoch, a slot's generation wraps after `2^generationBits` recycles (256 by default), so a very old ref can resolve again. If refs span that many recycles, increase `generationBits` via `createWorld({ indexBits, generationBits })`, keeping `indexBits + generationBits <= 32`.
- Query iteration is synchronous and direct. Use command buffers for structural changes inside systems. If a nested pass overlaps the outer query and an entity then moves to another matching archetype, the outer pass can visit it twice.
- Reactive query buffers must be drained by the caller.
- Serialization accepts trusted snapshots; hostile input is bounded but not a sandbox.
- `fromJSON` / `deserializeWorld` re-create entities in snapshot order with fresh ids; EntityIds stored inside component data are not remapped.
- `toJSON`, `serializeWorld`, delta `capture()` and worker snapshots store neither relation edges nor the data returned by `getRelationData`. A full restore starts with no edges: map your own saved ids to the new entity ids first, then call `addRelation` for each edge. Delta `apply()` neither copies nor removes edges.
- No build-mode-gated runtime validation policy is promised.
- Worker support depends on `SharedArrayBuffer`, transfer support, and browser isolation policy.

## Current Caveats

- Queries are cached process-wide, and reactive (enter/exit) source queries are indexed process-wide by component: a structural change visits every such source that references the changed component, whichever world registered it.
- Exclusive relation cleanup avoids a full relation-capacity scan (via a reverse index it touches only `O(incoming)` exclusive edges), but it still walks every relation's `data` payload sources and `outgoing` (non-exclusive) edge lists on every destroy: `O(incoming + data sources + outgoing sources)` across all relations, even for entities with no relations.
- Lint reports `noExplicitAny` warnings, mostly test casts plus the public query callback types (typed per arity only in a future design).
