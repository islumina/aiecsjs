import { describe, expect, it } from 'vitest'
import {
  addComponent,
  createEntity,
  createWorld,
  defineComponent,
  defineObjectComponent,
  defineQuery,
  destroyEntity,
  enterQuery,
  entityExists,
  exitQuery,
  getComponent,
  getEntityIndex,
  hasComponent,
  removeComponent,
  runQuery,
} from '../src/index.js'
import { observe, onAdd, onRemove } from '../src/observers.js'

describe('addComponent during an AoS factory', () => {
  it('cancels an add after destruction and leaves the recycled slot clean', () => {
    const w = createWorld()
    const e = createEntity(w)
    let calls = 0
    const Bag = defineObjectComponent(() => {
      calls++
      if (calls === 1) destroyEntity(w, e)
      return { calls }
    })
    const q = defineQuery([Bag])
    const enter = enterQuery(q)
    const added: number[] = []
    onAdd(w, Bag, (id) => added.push(id))
    addComponent(w, e, Bag)
    expect(entityExists(w, e)).toBe(false)
    expect.soft(runQuery(w, q)).toEqual([])
    expect.soft(runQuery(w, enter)).toEqual([])
    expect.soft(added).toEqual([])

    const next = createEntity(w)
    expect(getEntityIndex(next)).toBe(getEntityIndex(e))
    addComponent(w, next, Bag)
    expect(getComponent(w, next, Bag)).toEqual({ calls: 2 })
    expect(runQuery(w, q)).toEqual([next])
    expect(added).toEqual([next])
  })

  it.each(['add', 'remove'] as const)('preserves a nested %s of another component', (op) => {
    const w = createWorld()
    const e = createEntity(w)
    const P = defineComponent({ x: 'f32' })
    const adding = op === 'add'
    if (!adding) addComponent(w, e, P, { x: 7 })
    const Bag = defineObjectComponent(() => {
      if (adding) addComponent(w, e, P, { x: 7 })
      else removeComponent(w, e, P)
      return {}
    })
    const positions = defineQuery([P])
    const final = defineQuery(adding ? [P, Bag] : { all: [Bag], none: [P] })
    const transition = adding ? enterQuery(positions) : exitQuery(positions)
    const enter = enterQuery(final)
    const events: string[] = []
    onAdd(w, P, () => events.push('add'))
    onRemove(w, P, () => events.push('remove'))
    observe(w, final, 'add', () => events.push('match'))

    addComponent(w, e, Bag)
    expect(hasComponent(w, e, P)).toBe(adding)
    expect(runQuery(w, positions)).toEqual(adding ? [e] : [])
    expect(runQuery(w, final)).toEqual([e])
    expect(runQuery(w, transition)).toEqual([e])
    expect(runQuery(w, enter)).toEqual([e])
    expect(events).toEqual([op, 'match'])
    if (!adding) addComponent(w, e, P)
    const columns = getComponent(w, e, P) as { x: Float32Array }
    expect(columns.x[getEntityIndex(e)]).toBe(adding ? 7 : 0)
  })

  it('applies initial to the nested instance without a second add', () => {
    const w = createWorld()
    const e = createEntity(w)
    const inner = { n: 0 }
    let nested = false
    const Bag = defineObjectComponent((): { n: number } => {
      if (nested) return inner
      nested = true
      addComponent(w, e, Bag)
      return { n: -1 }
    })
    const q = defineQuery([Bag])
    const enter = enterQuery(q)
    const seen: unknown[] = []
    onAdd(w, Bag, () => seen.push(getComponent(w, e, Bag)))
    addComponent(w, e, Bag, { n: 7 })
    expect(getComponent(w, e, Bag)).toBe(inner)
    expect(inner.n).toBe(7)
    expect(seen).toEqual([inner])
    expect(runQuery(w, enter)).toEqual([e])
    expect(runQuery(w, q)).toEqual([e])
  })

  it('leaves the entity untouched when the factory throws', () => {
    const w = createWorld()
    const e = createEntity(w)
    const Bag = defineObjectComponent(() => {
      throw new Error('factory failed')
    })
    let adds = 0
    onAdd(w, Bag, () => adds++)
    expect(() => addComponent(w, e, Bag)).toThrow('factory failed')
    expect(entityExists(w, e)).toBe(true)
    expect(hasComponent(w, e, Bag)).toBe(false)
    expect(runQuery(w, defineQuery([Bag]))).toEqual([])
    expect(adds).toBe(0)
  })
})
