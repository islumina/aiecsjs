import { expect, it } from 'vitest'
import {
  addComponent,
  createEntity,
  createWorld,
  defineQuery,
  defineTag,
  destroyEntity,
  type EntityId,
  getEntityIndex,
  hasComponent,
  removeComponent,
  resetWorld,
  runQuery,
  type World,
} from '../../src/index.js'
import { getWorldState } from '../../src/internal/world.js'
import { observe, onAdd } from '../../src/observers.js'
import { deserializeWorld, serializeWorld } from '../../src/serialize.js'

function checkMask(world: World, eid: EntityId) {
  const state = getWorldState(world)
  const idx = getEntityIndex(eid)
  const arch = state.archetypes[state.entityArchetype[idx]!]!
  const words = state.options.maskWordCount
  expect(state.entityMask.slice(idx * words, (idx + 1) * words)).toEqual(arch.mask)
  return arch
}

it('keeps slot and archetype masks aligned through moves, restore and slot reuse', () => {
  const world = createWorld()
  createEntity(world)
  const e = createEntity(world)
  const tags = Array.from({ length: 33 }, () => defineTag())
  for (const tag of tags) {
    addComponent(world, e, tag)
    expect(hasComponent(world, e, tag)).toBe(true)
    checkMask(world, e)
  }
  const last = tags[32]!
  const copy = deserializeWorld(serializeWorld(world))
  const restored = runQuery(copy, defineQuery([last]))[0]!
  checkMask(copy, restored)
  for (const tag of tags.reverse()) {
    removeComponent(copy, restored, tag)
    expect(hasComponent(copy, restored, tag)).toBe(false)
    checkMask(copy, restored)
  }
  destroyEntity(world, e)
  expect(checkMask(world, e).id).toBe(0)
  const replacement = createEntity(world)
  addComponent(world, replacement, last)
  expect(hasComponent(world, replacement, last)).toBe(true)
  checkMask(world, replacement)
})

it('reuses the same transition across reset without sharing edges between worlds', () => {
  const world = createWorld()
  const tag = defineTag()
  const e = createEntity(world)
  const empty = checkMask(world, e)
  addComponent(world, e, tag)
  const dest = checkMask(world, e)
  resetWorld(world)
  expect(empty.edges?.get(0)).toBe(dest)
  const next = createEntity(world)
  addComponent(world, next, tag)
  expect(checkMask(world, next)).toBe(dest)
  const other = createWorld()
  const id = createEntity(other)
  addComponent(other, id, tag)
  expect(checkMask(other, id)).not.toBe(dest)
})

it('keeps outer query snapshots stable when an add handler immediately removes the tag', () => {
  const world = createWorld()
  const tag = defineTag()
  const q = defineQuery([tag])
  const e = createEntity(world)
  const events: string[] = []
  onAdd(world, tag, (id) => removeComponent(world, id, tag))
  observe(world, q, 'add', () => events.push('add'))
  observe(world, q, 'remove', () => events.push('remove'))
  addComponent(world, e, tag)
  addComponent(world, e, tag)
  expect(events).toEqual(['remove', 'add', 'remove', 'add'])
  expect(checkMask(world, e).id).toBe(0)
})
