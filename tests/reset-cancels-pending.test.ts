import { describe, expect, it } from 'vitest'
import { createCommandBuffer, flush } from '../src/commands.js'
import {
  addComponent,
  createEntity,
  createWorld,
  defineObjectComponent,
  defineQuery,
  defineTag,
  entityExists,
  exitQuery,
  getWorldSize,
  hasComponent,
  removeComponent,
  resetWorld,
  runQuery,
} from '../src/index.js'
import { observe, onAdd, onRemove } from '../src/observers.js'

describe('removeComponent across a reset', () => {
  it('leaves the replacement entity and its component alone', () => {
    const w = createWorld()
    const Tag = defineTag()
    const q = defineQuery([Tag])
    const exit = exitQuery(q)
    const events: string[] = []
    const e = createEntity(w)
    addComponent(w, e, Tag)
    onRemove(w, Tag, () => {
      resetWorld(w)
      expect(createEntity(w)).toBe(e)
      addComponent(w, e, Tag)
    })
    observe(w, q, 'remove', () => events.push('left'))
    runQuery(w, exit)

    removeComponent(w, e, Tag)

    expect(hasComponent(w, e, Tag)).toBe(true)
    expect(runQuery(w, q)).toEqual([e])
    expect(runQuery(w, exit)).toEqual([])
    expect(events).toEqual([])
  })

  it('still lets the handler remove the component from the replacement', () => {
    const w = createWorld()
    const Tag = defineTag()
    const e = createEntity(w)
    addComponent(w, e, Tag)
    let calls = 0
    onRemove(w, Tag, () => {
      if (calls++ > 0) return
      resetWorld(w)
      addComponent(w, createEntity(w), Tag)
      removeComponent(w, e, Tag)
    })

    removeComponent(w, e, Tag)

    expect(calls).toBe(2)
    expect(entityExists(w, e)).toBe(true)
    expect(hasComponent(w, e, Tag)).toBe(false)
  })
})

describe('flush across a reset', () => {
  it('skips every command queued before the reset and runs later ones', () => {
    const w = createWorld()
    const Old = defineTag()
    const New = defineTag()
    const e = createEntity(w)
    const cb = createCommandBuffer(w)
    cb.create()
    cb.add(e, Old)
    cb.remove(e, New)
    cb.destroy(e)
    resetWorld(w)
    expect(createEntity(w)).toBe(e)
    addComponent(w, e, New)
    const spawned = cb.create()
    cb.add(spawned, New)

    flush(cb)

    expect(entityExists(w, e)).toBe(true)
    expect(hasComponent(w, e, Old)).toBe(false)
    expect(hasComponent(w, e, New)).toBe(true)
    expect(getWorldSize(w)).toBe(2)
    expect(runQuery(w, defineQuery([New]))).toHaveLength(2)
  })

  it.each(['factory', 'onAdd'])('stops the round when a %s resets the world', (source) => {
    const w = createWorld()
    const Tag = defineTag()
    const a = createEntity(w)
    const b = createEntity(w)
    const restart = () => {
      resetWorld(w)
      expect([createEntity(w), createEntity(w)]).toEqual([a, b])
    }
    const First =
      source === 'factory'
        ? defineObjectComponent(() => {
            restart()
            return {}
          })
        : defineTag()
    if (source === 'onAdd') onAdd(w, First, restart)
    const cb = createCommandBuffer(w)
    cb.add(a, First)
    cb.add(b, Tag)
    cb.destroy(a)

    flush(cb)

    expect(entityExists(w, a)).toBe(true)
    expect(hasComponent(w, b, Tag)).toBe(false)
  })

  it('stops the destroy phase when an onRemove handler resets the world', () => {
    const w = createWorld()
    const Tag = defineTag()
    const a = createEntity(w)
    const b = createEntity(w)
    addComponent(w, a, Tag)
    onRemove(w, Tag, () => {
      resetWorld(w)
      createEntity(w)
      createEntity(w)
    })
    const cb = createCommandBuffer(w)
    cb.destroy(a)
    cb.destroy(b)

    flush(cb)

    expect(getWorldSize(w)).toBe(2)
  })

  it('runs commands queued after a reset inside the same flush', () => {
    const w = createWorld()
    const Old = defineTag()
    const New = defineTag()
    const cb = createCommandBuffer(w)
    onAdd(w, Old, () => {
      resetWorld(w)
      cb.add(cb.create(), New)
    })
    cb.add(cb.create(), Old)

    flush(cb)

    expect(getWorldSize(w)).toBe(1)
    expect(runQuery(w, defineQuery([New]))).toHaveLength(1)
  })

  it('does not resolve a placeholder from before the reset', () => {
    const w = createWorld()
    const Tag = defineTag()
    const cb = createCommandBuffer(w)
    const spawned = cb.create()
    onAdd(w, Tag, () => {
      resetWorld(w)
      createEntity(w)
      cb.destroy(spawned)
    })
    cb.add(spawned, Tag)

    expect(() => flush(cb)).toThrow('unresolved placeholder')
    expect(getWorldSize(w)).toBe(1)
  })
})
