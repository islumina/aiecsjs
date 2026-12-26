import { expect, it } from 'vitest'
import { createCommandBuffer, flush } from '../src/commands.js'
import {
  addComponent,
  createEntity,
  createWorld,
  defineObjectComponent,
  defineQuery,
  enterQuery,
  entityExists,
  hasComponent,
  resetWorld,
  runQuery,
  setComponent,
} from '../src/index.js'
import { observe, onAdd } from '../src/observers.js'

it.each(['add', 'set', 'flush'])('cancels a stale %s when a factory resets the world', (op) => {
  const w = createWorld()
  const e = createEntity(w)
  const Bag = defineObjectComponent(() => {
    resetWorld(w)
    expect(createEntity(w)).toBe(e)
    return { coins: 0 }
  })
  const q = defineQuery([Bag])
  const enter = enterQuery(q)
  const events: string[] = []
  onAdd(w, Bag, () => events.push('add'))
  observe(w, q, 'add', () => events.push('match'))
  const initial = { coins: 5 }
  if (op === 'flush') {
    const buffer = createCommandBuffer(w)
    buffer.add(e, Bag, initial)
    flush(buffer)
  } else if (op === 'set') {
    setComponent(w, e, Bag, initial)
  } else {
    addComponent(w, e, Bag, initial)
  }

  expect(entityExists(w, e)).toBe(true)
  expect(hasComponent(w, e, Bag)).toBe(false)
  expect(runQuery(w, q)).toEqual([])
  expect(runQuery(w, enter)).toEqual([])
  expect(events).toEqual([])
})
