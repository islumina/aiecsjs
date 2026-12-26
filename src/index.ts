// aiecsjs — public root entry.
// Re-exports the core API.

import { disposeWorld } from './internal/world.js'

export { VERSION } from './version.js'

// Component lookup and mask-change → reactive-query wiring live in
// internal/query.ts, so they survive a bundler dropping this entry module
// (`sideEffects: false`) when a consumer imports only re-exported names.
// Observer dispatch is registered lazily by observers.ts on first import.
// Relations cleanup is registered lazily by relations.ts on first import.

// --- Component ---
export {
  addComponent,
  defineComponent,
  defineObjectComponent,
  defineTag,
  getComponent,
  hasComponent,
  removeComponent,
  setComponent,
} from './internal/component.js'
// --- Entity ---
export {
  createEntity,
  destroyEntity,
  entityExists,
  getEntityGeneration,
  getEntityIndex,
  isEntity,
  packEntity,
} from './internal/entity.js'
// --- System ---
export { pipe } from './internal/pipe.js'
// --- Query ---
export {
  defineQuery,
  enterQuery,
  exitQuery,
  forEachEntity,
  forEachEntityIndexed,
  iterQuery,
  queryArchetypes,
  runQuery,
} from './internal/query.js'
// --- Type re-exports ---
export type {
  AoSComponent,
  Archetype,
  ComponentInit,
  ComponentLike,
  ComponentView,
  EntityId,
  Query,
  QueryDescriptor,
  SoAColumns,
  SoAComponent,
  SoAFieldDecl,
  SoAFieldType,
  SoASchema,
  System,
  TagComponent,
  World,
  WorldOptions,
} from './internal/types.js'

export { Types } from './internal/types.js'
// --- World ---
export {
  createWorld,
  disposeWorld,
  getWorldCapacity,
  getWorldSize,
  isWorld,
  resetWorld,
} from './internal/world.js'

// Defined here rather than in world.ts, so the other entry points do not carry it.
/** @deprecated Since 0.2.0. Use {@link disposeWorld} instead. Scheduled for removal in 1.0. */
export const destroyWorld = disposeWorld

// --- Utility ---
/**
 * Tests whether SharedArrayBuffer is defined at module load. This does not test worker transfer or
 * isolation policy.
 */
export const IS_SAB_SUPPORTED: boolean = typeof SharedArrayBuffer !== 'undefined'

// --- Errors ---
export { EcsError } from './internal/errors.js'

// --- EntityRef (ABA-safe references) ---
export type { EntityRef } from './ref.js'
export { aliveRef, deref, EntityNotAliveError, refOf } from './ref.js'
