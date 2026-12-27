# aiecsjs Review

Current review state after the 2026-12-14 ai*js 0.7.x patch review. Historical fixed findings were summarised to keep AI context focused on still-relevant work.

## Current Known Issues / Backlog

| Priority | Area | Status | Notes |
| --- | --- | --- | --- |
| P3 | Reactive buffers | Documented | Enter/exit buffers are unbounded until drained; callers must poll/clear them. |
| P3 | Snapshot entity ids | Documented | `fromJSON` / `deserializeWorld` re-create entities in snapshot order with fresh ids (holes in the slot range close up), so EntityIds stored inside component data are not remapped. Deferred: keeping slot indices on restore would let one hostile `eid` force the full-capacity allocation that the ECS-S-01 clamp prevents; it needs a design (an id remap table or a bounded slot-preserving restore). Delta `apply()` already keeps slots within the target's `maxEntities`. |
| P3 | Query argument typing | Deferred | The query functions accept a raw component array at runtime, but their TypeScript signatures take `Query` only, so TypeScript users must call `defineQuery` (the README does). Deferred: widening the signatures is an API addition that belongs with the per-arity query typing design below. |
| P3 | Lint noise | Documented | The `any` in the public query callback types is kept for 1.0. Biome reports 84 `noExplicitAny` warnings (was 133): 80 are casts in tests, and the 4 in `src` are the public `forEachEntity` / `forEachEntityIndexed` callback types and `ComponentLike`. Removing those needs per-arity query typing across the public API; the 0.6.0 pass only made local, behaviour-free reductions with identical public `.d.ts` signatures. |
| P2 | D02: removal on a recycled slot | Documented | Kept as the 1.0 behaviour. While an old component's removal is in flight, its slot/bit guard suppresses a remove on the next generation. Scoping the guard to the entity lifetime would deliver an additional nested removal. |
| P2 | D03: removal during destroy | Documented | Kept as the 1.0 behaviour. During `destroyEntity`, an `onRemove` handler that calls `removeComponent` for the same component receives a second removal callback. Coalescing these calls changes notification delivery. |
| P1 | D04: entity destroyed by an AoS factory | Documented | Kept as the 1.0 behaviour. Since 0.7.3 the add returns silently. Throwing `EcsError` instead would change behaviour. |
| P2 | D05: disposal during query iteration | Documented | Kept as the 1.0 behaviour. An active pass can yield more IDs after disposal and throw on the next archetype. Stopping at disposal changes which callbacks run and how a suspended iterator finishes. |
| P2 | D06: nested query iteration | Documented | Kept as the 1.0 behaviour. A nested pass can overwrite the outer visit stamps. Moving the current entity to a later matching archetype can then deliver it twice. Enforcing one visit would change callback delivery. |
| P2 | D07: queries matching an empty entity | Documented | Kept as the 1.0 behaviour. Creating or destroying a bare entity can leave enter/exit buffers empty for an empty or none-only query. Recording these events changes the stream that consumers drain. |
| P2 | D08: AoS defaults on restore | Documented | Kept as the 1.0 behaviour. Restoring a snapshot overlays saved properties on factory defaults, so a deleted default property can return. Exact restoration would also drop defaults added since an older save. |
| P3 | D09: SoA layout comparison | Documented | Kept as the 1.0 behaviour. Snapshot field names containing layout delimiters can make different schemas compare equal. A field-by-field check would reject some snapshots accepted today. |

## Fixed Summary

- D01: a world reset inside `onRemove` ends the pending `removeComponent`, so a replacement entity with the same ID keeps its component.
- D10: a world reset inside an AoS factory cancels the pending add even when the same packed ID is live again. Reuse within one epoch still follows the chosen generation width.
- D11: `flush()` skips commands queued before a world reset, including a reset during the flush. They used to run on replacement entities with the same ID.
- D04: `addComponent` checks liveness and membership after the AoS factory returns, then migrates from the current archetype. A nested add of the same component owns the instance and the add notifications.
- DOC-03: delta documentation describes strict component resolution and additive updates. Only full snapshot loaders expose the skip and best-effort options.
- DOC-02: worker documentation describes independent component storage after adopt or attach. A regression test covers both SoA and AoS values.
- DOC-01: the stability contract and API reference describe compatible keyed component redefinition, including reuse of the existing ID.
- ECS-03: `createLoop().stop()` recognises a pending animation frame with request ID zero and cancels it once.
- ECS-02: world disposal releases signal-bound observers. Other worlds using the same signal keep their subscriptions.
- ECS-02 size follow-up: observers reuse the query mask matcher, retaining the entity offset for set and destroy notifications.
- ECS-01: `destroyEntity` checks that it still owns the teardown before cleaning up relations, preserving the replacement entity's edges after a re-entrant reset.

- `defineQuery()` rejects non-object descriptors, non-array `all`/`any`/`none` term lists, and sparse array holes with `TypeError`.
- `defineComponent()` rejects non-object or array `schema` values with `TypeError('aiecsjs: schema must be an object')`.
- `detachWorld()` delegates directly to `disposeWorld()`, handling nullish world handles idempotently without throwing on `world.id`.
- `onAdd`, `onRemove`, `onSet` and `observe` attach `signal.addEventListener` before adding the observer entry to `state.observers`, so a malformed `options.signal` throws `TypeError` without leaking an observer.
- `addComponent` records reactive mask changes before firing `onAdd` / query `'add'` observers (matching `removeComponent`), fixing reactive enter/exit ordering on re-entrant removal inside `onAdd`.
- `defineComponent` rejects non-positive or non-integer tuple vector lengths with `TypeError`.
- `aiecsjs/loop` exports `Loop` and `LoopOptions`, completing public subpath signature type exports.
- Delta `apply()` checks `readOnly` via `getWritableState`, so an empty delta on a read-only world throws `EcsError`.
- `resetWorld` advances the world epoch so refs cannot resolve to replacement entities after a reset.

- Query matching compares required mask words as unsigned integers, including their high bit.

- `fromJSON` disposes of its new world before rethrowing a restore error, so JSON, binary and worker snapshot loads no longer leak a registry entry.
- Binary snapshots and delta signatures write non-finite SoA values as `"Infinity"` / `"-Infinity"` / `"NaN"` instead of JSON `null` (loaded as 0); snapshots without such values keep their exact bytes and format 2.
- `destroyEntity` records one reactive exit per query that matched before the destroy and never an enter, instead of replaying intermediate masks that made `none`-term queries report a spurious enter.
- `removeComponent` clears storage and records the reactive exit before query `remove` observers run, so a handler that re-adds the component keeps its data.
- Query column views follow each `defineQuery` call's declaration order instead of the first order cached for the same component set, for `enterQuery` / `exitQuery` views too; orders share one id, one per-world registration and one reactive buffer.
- `addRelation` throws `EcsError` for a dead source or target, so a recycled slot no longer inherits an edge added to its dead predecessor. `removeRelation` checks both generations before removing an edge from a recycled slot.
- Snapshots are format 2 with a component table; components have optional stable keys (re-defining a key with the same kind and field layout, as HMR does, returns the existing component), and every loader (`fromJSON`, `deserializeWorld`, delta `apply()`, `adoptSnapshot`, `attachWorld`) resolves them by key (by id when keyless) and rejects unknown components (unless `onUnknownComponent: 'skip'`) and kind/SoA-field mismatches before creating or writing anything; 0.5.x snapshots load only with `onUnknownVersion: 'best-effort'`.
- `createWorld` rejects non-integer `initialCapacity` / `maxEntities` / `indexBits` / `generationBits` before its range checks, instead of truncating typed arrays.
- `resetWorld` rejects read-only (worker-attached) worlds like every other mutator.
- Every plain `Error` misuse throw is `EcsError` with the same message.
- Non-function observer handlers, `forEachEntity` / `forEachEntityIndexed` / `withCommandBuffer` callbacks, `pipe` systems and AoS factories, nullish AoS factory results, non-relation handles and a bad `createLoop` configuration are rejected at the call instead of failing later.
- `enterQuery` / `exitQuery` / `observe` accept raw component arrays and reject other non-Query input without caching a broken reactive query.
- A failing AoS factory leaves the entity unchanged instead of half-added.
- The `components` allowlist of `deserializeWorld` applies to local components, not the snapshot's source ids.
- package.json `exports` resolve `.d.cts` types under `require`.
- The README Quick Start no longer replaces a SoA column with a string.
- `noExplicitAny` warnings reduced from 133 to 84 with unchanged public types.
- `destroyEntity` no longer recurses or corrupts state when an onRemove/observe handler destroys (or resets) the same entity during teardown.
- `sideEffects: false` no longer lets bundlers drop the component/mask-change registration wiring, which broke queries in bundled consumers.
- Query observers (`observe(..., 'add'|'remove')`) fire on real match transitions instead of missing `none`-term enter/exit and firing spurious removes.
- The delta serializer replicates AoS component changes instead of aliasing live objects and comparing them to themselves.
- `toJSON`/delta capture no longer drop component-less live entities (archetype 0) from snapshots.
- `flush()` detaches the command-buffer queue before applying it, so a failed flush no longer replays Phase 1 and duplicates entities on retry.
- Command-buffer ops queued mid-flush (from onAdd/onRemove handlers) are resolved in further rounds instead of throwing or being silently dropped.
- Component-level `onRemove` handlers can read the outgoing component on the `removeComponent` path, matching the `destroyEntity` path.
- `forEachEntity`/`forEachEntityIndexed`/`iterQuery`/`runQuery` accept raw component arrays and throw a clear `TypeError` for other non-Query input instead of silently iterating nothing.
- In-loop `addComponent`/`removeComponent` that moves the visited entity no longer causes double-visits or skipped entities within one `forEachEntity` pass.
- `observe(..., 'set')` fires only for entities that actually match the query, and for `any`-only components too.
- `fromJSON`/`toJSON` deep-copy AoS component data on both capture and restore, keeping nested values independent across the source world, checkpoint and restored worlds.
- Dual ESM+CJS package copies share one component/query/world registry via a `globalThis` key, instead of colliding ids across copies.
- Restored worlds (`fromJSON`/`deserializeWorld`) carry `maxEntities`/`indexBits`/`generationBits` from the snapshot instead of falling back to defaults.
- The fixed-timestep loop ends a stale tick chain on stop/restart instead of stacking concurrent chains or yielding a wrong dt/alpha.
- Reactive (enter/exit) queries no longer register foreign components as a side effect of unrelated structural changes.
- `observe()` on an enter/exitQuery registers the source query directly instead of forcing registration via `runQuery`, which previously left the observer permanently inert.
- `iterQuery`/`forEachEntity`/`forEachEntityIndexed` drain their reactive buffer up front, so an early `break` or a throwing callback no longer re-delivers already-seen entities.
- README/STABILITY state relation-destroy cost as `O(incoming + data sources + outgoing sources)`, not `O(incoming)` alone.
- Delta `apply()` rejects non-integer `eid`s instead of corrupting entity-slot allocation.
- `deref`/`aliveRef` docs say "never throws for a live world" instead of an unqualified "never throws" — both throw `EcsError` once the world is disposed.
- The fixed-timestep loop clamps `dtMs` to non-negative, so a first-tick timestamp earlier than `start()`'s sample can no longer drive `onRender`'s alpha negative.
- `createEntity`'s maxEntities guard throws `EcsError` (matching the JSDoc), not a plain `Error`.
- Hostile snapshot capacity restore is clamped.
- Query loops re-read archetype size and current contents instead of relying on stale loop bounds.
- Worker transferable snapshot types now include `SharedArrayBuffer | ArrayBuffer`.
- README no longer promises build-mode-gated validation that the runtime does not provide.
- Exclusive relation destroy cleanup's slot cleanup is `O(incoming)` via a reverse index (was `O(capacity)`); large sparse relation tables no longer pay a full-capacity scan per destroy.

## Verification Baseline

- `pnpm typecheck`
- `pnpm test`
- `pnpm verify:docs`
- `pnpm verify:exports`
- `pnpm verify:dist`
- `pnpm verify:llms`
- `pnpm check:size`
- `pnpm lint` exits successfully but emits 84 known `noExplicitAny` warnings.
