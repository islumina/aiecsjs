import { describe, expect, it } from 'vitest'
import {
  addComponent,
  createEntity,
  createWorld,
  defineComponent,
  defineQuery,
  defineTag,
  destroyEntity,
  EcsError,
  type EntityId,
  enterQuery,
  exitQuery,
  forEachEntity,
  forEachEntityIndexed,
  getComponent,
  getEntityGeneration,
  getEntityIndex,
  hasComponent,
  iterQuery,
  queryArchetypes,
  removeComponent,
  runQuery,
  setComponent,
  Types,
} from '../src/index.js'
import { getWorldState } from '../src/internal/world.js'
import { observe } from '../src/observers.js'

const Position = defineComponent({ x: Types.f32, y: Types.f32 })
const Velocity = defineComponent({ x: Types.f32, y: Types.f32 })
const Health = defineComponent({ hp: Types.i32 })
const Dead = defineTag()

describe('query', () => {
  for (const term of ['all', 'none', 'any'] as const) {
    it.each([31, 63])(
      `matches ${term} at bit %i in queries, enter buffers and add observers`,
      (bit) => {
        const w = createWorld()
        const e = createEntity(w)
        const anchor = defineTag()
        addComponent(w, e, anchor)
        for (let i = 1; i < bit; i++) addComponent(w, e, defineTag())
        const tag = defineTag()
        const q = defineQuery(term === 'all' ? [tag] : { all: [anchor], [term]: [tag] })
        if (term === 'none') addComponent(w, e, tag)
        const enters = enterQuery(q)
        const added: EntityId[] = []
        observe(w, q, 'add', (eid) => added.push(eid))
        expect(runQuery(w, q)).toEqual([])
        if (term === 'none') removeComponent(w, e, tag)
        else addComponent(w, e, tag)
        expect({ query: runQuery(w, q), enters: runQuery(w, enters), added }).toEqual({
          query: [e],
          enters: [e],
          added: [e],
        })
      },
    )
  }

  it('defineQuery (array) === defineQuery ({ all }) for same components', () => {
    const a = defineQuery([Position, Velocity])
    const b = defineQuery({ all: [Position, Velocity] })
    expect(a.id).toBe(b.id)
  })

  it('defineQuery is order-invariant', () => {
    const a = defineQuery([Position, Velocity])
    const b = defineQuery([Velocity, Position])
    expect(a.id).toBe(b.id)
  })

  it('runQuery returns matching entities', () => {
    const w = createWorld()
    const e1 = createEntity(w)
    const e2 = createEntity(w)
    const e3 = createEntity(w)
    addComponent(w, e1, Position, { x: 1, y: 1 })
    addComponent(w, e1, Velocity, { x: 0, y: 1 })
    addComponent(w, e2, Position, { x: 2, y: 2 })
    addComponent(w, e3, Velocity, { x: 5, y: 5 })
    const movers = defineQuery([Position, Velocity])
    const result = runQuery(w, movers)
    expect(result.length).toBe(1)
    expect(result).toContain(e1)
  })

  it('iterQuery yields each matching entity once', () => {
    const w = createWorld()
    for (let i = 0; i < 5; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
    }
    const q = defineQuery([Position])
    const ents = [...iterQuery(w, q)]
    expect(ents.length).toBe(5)
  })

  it('forEachEntity calls fn with column views', () => {
    const w = createWorld()
    const ents: number[] = []
    for (let i = 0; i < 3; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i + 1 })
      addComponent(w, e, Velocity, { x: 10, y: 20 })
      ents.push(e as number)
    }
    const movers = defineQuery([Position, Velocity])
    forEachEntity(w, movers, (e, pos: any, vel: any) => {
      pos.x[e] += vel.x[e]
      pos.y[e] += vel.y[e]
    })
    for (const e of ents) {
      const pos = w as any
      // Read back via Position column from getComponent indirectly: we know x === i+10
    }
  })

  it('query none clause excludes entities', () => {
    const w = createWorld()
    const alive = createEntity(w)
    const dead = createEntity(w)
    addComponent(w, alive, Position, { x: 1, y: 1 })
    addComponent(w, dead, Position, { x: 2, y: 2 })
    addComponent(w, dead, Dead)
    const q = defineQuery({ all: [Position], none: [Dead] })
    const result = runQuery(w, q)
    expect(result).toContain(alive)
    expect(result).not.toContain(dead)
  })

  it('query any clause matches entities with any of the listed components', () => {
    const w = createWorld()
    const e1 = createEntity(w)
    const e2 = createEntity(w)
    const e3 = createEntity(w)
    addComponent(w, e1, Position, { x: 1, y: 1 })
    addComponent(w, e1, Velocity, { x: 0, y: 0 })
    addComponent(w, e2, Position, { x: 2, y: 2 })
    addComponent(w, e2, Health, { hp: 99 })
    addComponent(w, e3, Position, { x: 3, y: 3 })
    const q = defineQuery({ all: [Position], any: [Velocity, Health] })
    const result = runQuery(w, q)
    expect(result).toContain(e1)
    expect(result).toContain(e2)
    expect(result).not.toContain(e3)
  })

  it('defineQuery rejects non-component values', () => {
    expect(() => defineQuery([{ foo: 1 } as any])).toThrow()
  })

  it('queryArchetypes returns matched archetypes', () => {
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    const q = defineQuery([Position])
    const arcs = queryArchetypes(w, q)
    expect(arcs.length).toBeGreaterThan(0)
  })
})

describe('forEachEntityIndexed', () => {
  const DEFAULT_INDEX_MASK = 0xffffff // default indexBits=24

  // A1 invariant (0.5.3): forEachEntityIndexed yields the masked column index `i`
  // alongside the packed EntityId, so `pos.x[i]` is correct WITH NO manual masking
  // even after a slot is recycled (gen >= 1) — the exact scenario where `pos.x[e]`
  // would corrupt by reading an out-of-bounds slot. Mirrors the forEachEntity
  // recycle regression in tests/entity.test.ts but proves the indexed helper makes
  // the safe path the default.
  it('recycle-correctness: i === getEntityIndex(e) and pos.x[i] hits the right slot after recycle', () => {
    const w = createWorld()

    // Spawn a batch, destroy them so their slots return to the free list with a
    // bumped generation, then re-spawn so those slots are reused at gen >= 1.
    const firstWave: number[] = []
    for (let i = 0; i < 8; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: 0, y: 0 })
      addComponent(w, e, Velocity, { x: 1, y: 2 })
      firstWave.push(e as number)
    }
    for (const e of firstWave) destroyEntity(w, e as any)

    const secondWave: number[] = []
    for (let i = 0; i < 8; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: 0, y: 0 })
      addComponent(w, e, Velocity, { x: 1, y: 2 })
      secondWave.push(e as number)
    }
    // At least one slot recycled with gen >= 1 → packed id diverges from its index.
    const recycled = secondWave.filter((e) => getEntityIndex(e as any) !== (e as any))
    expect(recycled.length).toBeGreaterThan(0)
    for (const e of recycled) {
      expect(getEntityGeneration(e as any)).toBeGreaterThanOrEqual(1)
    }

    // Movement-style loop indexing columns with the yielded `i` — NO manual masking.
    const movers = defineQuery([Position, Velocity])
    const dt = 0.5
    forEachEntityIndexed(w, movers, (e, i, pos: any, vel: any) => {
      // The whole point: `i` is the safe subscript and equals getEntityIndex(e).
      expect(i).toBe(getEntityIndex(e))
      pos.x[i] += vel.x[i] * dt
      pos.y[i] += vel.y[i] * dt
    })

    // Every live entity was integrated correctly, read back via the masked index.
    for (const e of secondWave) {
      const i = getEntityIndex(e as any)
      const pos = getComponent(w, e as any, Position) as any
      expect(pos.x[i]).toBeCloseTo(0.5) // 1 * 0.5
      expect(pos.y[i]).toBeCloseTo(1.0) // 2 * 0.5
    }

    // And confirm the masked index is in-bounds for the column (unlike the packed
    // id for a recycled entity, which the forEachEntity regression proves is past
    // the column end).
    const posStorage = getComponent(w, recycled[0] as any, Position) as any
    const recycledIndex = getEntityIndex(recycled[0] as any)
    expect(recycledIndex).toBeLessThan(posStorage.x.length)
    expect((recycled[0] as number) >= posStorage.x.length).toBe(true)
  })

  it('parity: i-sequence equals iterQuery indices and e-sequence equals forEachEntity', () => {
    const w = createWorld()
    for (let i = 0; i < 6; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
      addComponent(w, e, Velocity, { x: i, y: i })
    }
    const q = defineQuery([Position, Velocity])

    const indexedEs: number[] = []
    const indexedIs: number[] = []
    forEachEntityIndexed(w, q, (e, i) => {
      indexedEs.push(e as number)
      indexedIs.push(i)
    })

    // Same entity order as forEachEntity.
    const plainEs: number[] = []
    forEachEntity(w, q, (e) => {
      plainEs.push(e as number)
    })
    expect(indexedEs).toEqual(plainEs)

    // i-sequence equals the masked iterQuery order.
    const expectedIs = [...iterQuery(w, q)].map((e) => (e as number) & DEFAULT_INDEX_MASK)
    expect(indexedIs).toEqual(expectedIs)
    // And each yielded i is exactly e & mask.
    for (let k = 0; k < indexedEs.length; k++) {
      expect(indexedIs[k]).toBe(indexedEs[k]! & DEFAULT_INDEX_MASK)
    }
  })

  it('reactive: enterQuery yields correct indices and drains the buffer', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const entering = enterQuery(q)
    // Register q with this world first so bitToQueries is populated.
    runQuery(w, q)
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })

    const seen: Array<[number, number]> = []
    forEachEntityIndexed(w, entering, (eid, i) => {
      seen.push([eid as number, i])
    })
    expect(seen.length).toBe(1)
    expect(seen[0]![0]).toBe(e as number)
    expect(seen[0]![1]).toBe(getEntityIndex(e as any))

    // Second call — buffer is drained.
    const seen2: number[] = []
    forEachEntityIndexed(w, entering, (eid) => seen2.push(eid as number))
    expect(seen2.length).toBe(0)
  })

  it('reactive: exitQuery yields correct indices and drains the buffer', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const leaving = exitQuery(q)
    runQuery(w, q)
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    removeComponent(w, e, Position)

    const seen: Array<[number, number]> = []
    forEachEntityIndexed(w, leaving, (eid, i) => {
      seen.push([eid as number, i])
    })
    expect(seen.length).toBe(1)
    expect(seen[0]![0]).toBe(e as number)
    expect(seen[0]![1]).toBe(getEntityIndex(e as any))

    // Buffer drained on second pass.
    const seen2: number[] = []
    forEachEntityIndexed(w, leaving, (eid) => seen2.push(eid as number))
    expect(seen2.length).toBe(0)
  })

  it('iterQuery: an early break still drains the buffer exactly once', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const entering = enterQuery(q)
    runQuery(w, q)
    const e1 = createEntity(w)
    addComponent(w, e1, Position, { x: 0, y: 0 })
    const e2 = createEntity(w)
    addComponent(w, e2, Position, { x: 0, y: 0 })

    // Break out after the first entity without exhausting the generator.
    for (const _e of iterQuery(w, entering)) {
      break
    }

    // The buffer must already be detached/drained — a second read sees
    // nothing, not a re-delivery of e1 (and e2).
    expect(runQuery(w, entering)).toEqual([])
  })

  it('forEachEntity: a throwing callback still drains the buffer exactly once', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const entering = enterQuery(q)
    runQuery(w, q)
    const e1 = createEntity(w)
    addComponent(w, e1, Position, { x: 0, y: 0 })
    const e2 = createEntity(w)
    addComponent(w, e2, Position, { x: 0, y: 0 })

    let calls = 0
    expect(() => {
      forEachEntity(w, entering, () => {
        calls++
        if (calls === 1) throw new Error('boom')
      })
    }).toThrow('boom')
    expect(calls).toBe(1)

    // The already-processed prefix (e1) must not be re-delivered on retry.
    const seen: number[] = []
    forEachEntity(w, entering, (eid) => seen.push(eid as number))
    expect(seen).toEqual([])
  })

  it('forEachEntityIndexed: a throwing callback still drains the buffer exactly once', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const leaving = exitQuery(q)
    runQuery(w, q)
    const e1 = createEntity(w)
    addComponent(w, e1, Position, { x: 0, y: 0 })
    const e2 = createEntity(w)
    addComponent(w, e2, Position, { x: 0, y: 0 })
    removeComponent(w, e1, Position)
    removeComponent(w, e2, Position)

    let calls = 0
    expect(() => {
      forEachEntityIndexed(w, leaving, () => {
        calls++
        if (calls === 1) throw new Error('boom')
      })
    }).toThrow('boom')
    expect(calls).toBe(1)

    const seen: number[] = []
    forEachEntityIndexed(w, leaving, (eid) => seen.push(eid as number))
    expect(seen).toEqual([])
  })

  it('reactive: returns early with no buffer / empty buffer', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const entering = enterQuery(q)
    // No buffer exists for this world yet → early return, no throw.
    let calls = 0
    forEachEntityIndexed(w, entering, () => {
      calls++
    })
    expect(calls).toBe(0)
  })

  // Arity coverage: exercise 0,1,2,3,4,5 and >=6 columns so every
  // callWithColsIndexed branch (cases 0-5 + spread default) runs.
  describe('arity coverage (callWithColsIndexed branches)', () => {
    const A1c = defineComponent({ a: Types.f32 })
    const A2c = defineComponent({ b: Types.f32 })
    const A3c = defineComponent({ c: Types.f32 })
    const A4c = defineComponent({ d: Types.f32 })
    const A5c = defineComponent({ e: Types.f32 })
    const A6c = defineComponent({ f: Types.f32 })

    it('0-column query calls fn with (e, i) only', () => {
      const w = createWorld()
      const q = defineQuery({ all: [], any: [] })
      const e = createEntity(w)
      let seenE = -1
      let seenI = -1
      let colCount = -1
      forEachEntityIndexed(w, q, (eid, i, ...cols) => {
        seenE = eid as number
        seenI = i
        colCount = cols.length
      })
      expect(seenE).toBe(e as number)
      expect(seenI).toBe(getEntityIndex(e as any))
      expect(colCount).toBe(0)
    })

    it('1-column query', () => {
      const w = createWorld()
      const q = defineQuery([A1c])
      const e = createEntity(w)
      addComponent(w, e, A1c, { a: 7 })
      let colCount = -1
      let val = -1
      forEachEntityIndexed(w, q, (_e, i, a: any) => {
        colCount = 1
        val = a.a[i]
      })
      expect(colCount).toBe(1)
      expect(val).toBe(7)
    })

    it('2-column query', () => {
      const w = createWorld()
      const q = defineQuery([A1c, A2c])
      const e = createEntity(w)
      addComponent(w, e, A1c, { a: 1 })
      addComponent(w, e, A2c, { b: 2 })
      let colCount = -1
      forEachEntityIndexed(w, q, (_e, _i, a, b) => {
        colCount = [a, b].length
      })
      expect(colCount).toBe(2)
    })

    it('3-column query', () => {
      const w = createWorld()
      const q = defineQuery([A1c, A2c, A3c])
      const e = createEntity(w)
      addComponent(w, e, A1c)
      addComponent(w, e, A2c)
      addComponent(w, e, A3c)
      let colCount = -1
      forEachEntityIndexed(w, q, (_e, _i, a, b, c) => {
        colCount = [a, b, c].length
      })
      expect(colCount).toBe(3)
    })

    it('4-column query', () => {
      const w = createWorld()
      const q = defineQuery([A1c, A2c, A3c, A4c])
      const e = createEntity(w)
      addComponent(w, e, A1c)
      addComponent(w, e, A2c)
      addComponent(w, e, A3c)
      addComponent(w, e, A4c)
      let colCount = -1
      forEachEntityIndexed(w, q, (_e, _i, a, b, c, d) => {
        colCount = [a, b, c, d].length
      })
      expect(colCount).toBe(4)
    })

    it('5-column query', () => {
      const w = createWorld()
      const q = defineQuery([A1c, A2c, A3c, A4c, A5c])
      const e = createEntity(w)
      addComponent(w, e, A1c)
      addComponent(w, e, A2c)
      addComponent(w, e, A3c)
      addComponent(w, e, A4c)
      addComponent(w, e, A5c)
      let colCount = -1
      forEachEntityIndexed(w, q, (_e, _i, a, b, c, d, f) => {
        colCount = [a, b, c, d, f].length
      })
      expect(colCount).toBe(5)
    })

    it('6+-column query (spread default branch)', () => {
      const w = createWorld()
      const q = defineQuery([A1c, A2c, A3c, A4c, A5c, A6c])
      const e = createEntity(w)
      addComponent(w, e, A1c)
      addComponent(w, e, A2c)
      addComponent(w, e, A3c)
      addComponent(w, e, A4c)
      addComponent(w, e, A5c)
      addComponent(w, e, A6c)
      let colCount = -1
      let seenI = -1
      forEachEntityIndexed(w, q, (eid, i, ...cols) => {
        colCount = cols.length
        seenI = i
        expect(i).toBe(getEntityIndex(eid))
      })
      expect(colCount).toBe(6)
      expect(seenI).toBe(getEntityIndex(e as any))
    })
  })
})

describe('enter/exit query', () => {
  it('enterQuery fires once when entity newly matches', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const newlyMatched = enterQuery(q)
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    const r1 = runQuery(w, newlyMatched)
    expect(r1).toContain(e)
    // Reading again clears the buffer
    const r2 = runQuery(w, newlyMatched)
    expect(r2.length).toBe(0)
  })

  it('exitQuery fires once when entity stops matching', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    const left = exitQuery(q)
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    removeComponent(w, e, Position)
    const r = runQuery(w, left)
    expect(r).toContain(e)
  })
})

// Naive linear-filter reference: rebuilds expected entity set by iterating
// every tracked entity and checking membership clause-by-clause via public API.
function naiveFilter(
  w: ReturnType<typeof createWorld>,
  entities: number[],
  spec: { all?: any[]; any?: any[]; none?: any[] },
): number[] {
  return entities.filter((e) => {
    if (spec.all) {
      for (const c of spec.all) if (!hasComponent(w, e as any, c)) return false
    }
    if (spec.any && spec.any.length > 0) {
      let hit = false
      for (const c of spec.any)
        if (hasComponent(w, e as any, c)) {
          hit = true
          break
        }
      if (!hit) return false
    }
    if (spec.none) {
      for (const c of spec.none) if (hasComponent(w, e as any, c)) return false
    }
    return true
  })
}

describe('query cross-check vs naive linear filter', () => {
  it('runQuery({all}) matches naive filter', () => {
    const w = createWorld()
    const ents: number[] = []
    for (let i = 0; i < 20; i++) {
      const e = createEntity(w)
      ents.push(e as number)
      if (i % 2 === 0) addComponent(w, e, Position, { x: i, y: i })
      if (i % 3 === 0) addComponent(w, e, Velocity, { x: 0, y: 0 })
    }
    const q = defineQuery({ all: [Position, Velocity] })
    const actual = [...runQuery(w, q)].sort((a, b) => a - b)
    const expected = naiveFilter(w, ents, { all: [Position, Velocity] }).sort((a, b) => a - b)
    expect(actual).toEqual(expected)
  })

  it('runQuery({all, none}) matches naive filter', () => {
    const w = createWorld()
    const ents: number[] = []
    for (let i = 0; i < 30; i++) {
      const e = createEntity(w)
      ents.push(e as number)
      addComponent(w, e, Position, { x: i, y: i })
      if (i % 5 === 0) addComponent(w, e, Dead)
    }
    const q = defineQuery({ all: [Position], none: [Dead] })
    const actual = [...runQuery(w, q)].sort((a, b) => a - b)
    const expected = naiveFilter(w, ents, { all: [Position], none: [Dead] }).sort((a, b) => a - b)
    expect(actual).toEqual(expected)
  })

  it('runQuery({all, any}) matches naive filter', () => {
    const w = createWorld()
    const ents: number[] = []
    for (let i = 0; i < 30; i++) {
      const e = createEntity(w)
      ents.push(e as number)
      addComponent(w, e, Position, { x: i, y: i })
      if (i % 2 === 0) addComponent(w, e, Velocity, { x: 0, y: 0 })
      if (i % 3 === 0) addComponent(w, e, Health, { hp: 100 })
    }
    const q = defineQuery({ all: [Position], any: [Velocity, Health] })
    const actual = [...runQuery(w, q)].sort((a, b) => a - b)
    const expected = naiveFilter(w, ents, { all: [Position], any: [Velocity, Health] }).sort(
      (a, b) => a - b,
    )
    expect(actual).toEqual(expected)
  })

  it('combined all + any + none matches naive filter', () => {
    const w = createWorld()
    const ents: number[] = []
    for (let i = 0; i < 40; i++) {
      const e = createEntity(w)
      ents.push(e as number)
      addComponent(w, e, Position, { x: i, y: i })
      if (i % 2 === 0) addComponent(w, e, Velocity, { x: 1, y: 1 })
      if (i % 3 === 0) addComponent(w, e, Health, { hp: 10 })
      if (i % 7 === 0) addComponent(w, e, Dead)
    }
    const spec = { all: [Position], any: [Velocity, Health], none: [Dead] }
    const q = defineQuery(spec)
    const actual = [...runQuery(w, q)].sort((a, b) => a - b)
    const expected = naiveFilter(w, ents, spec).sort((a, b) => a - b)
    expect(actual).toEqual(expected)
  })
})

describe('archetype migration boundary path', () => {
  const A = defineComponent({ a: Types.i32 })
  const B = defineComponent({ b: Types.i32 })
  const C = defineComponent({ c: Types.i32 })

  it('A -> A+B -> A+B+C -> A+C path lands the entity in the right archetype', () => {
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, A, { a: 1 })
    addComponent(w, e, B, { b: 2 })
    addComponent(w, e, C, { c: 3 })
    removeComponent(w, e, B)

    // Final shape: A + C, no B
    const qAC = defineQuery([A, C])
    const qB = defineQuery([B])
    expect([...runQuery(w, qAC)]).toContain(e)
    expect([...runQuery(w, qB)]).not.toContain(e)
  })
})

describe('query stability and cache invalidation', () => {
  it('mid-traversal mutation does not affect the already-taken snapshot', () => {
    const w = createWorld()
    for (let i = 0; i < 5; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
    }
    const q = defineQuery([Position])
    const r1 = runQuery(w, q)
    const seen: number[] = []
    for (const e of r1) {
      seen.push(e as number)
      // Mutate world mid-iteration: add a new matching entity
      const extra = createEntity(w)
      addComponent(w, extra, Position, { x: 99, y: 99 })
    }
    expect(seen.length).toBe(5)
    // After loop, a fresh runQuery sees the new entities
    const r2 = runQuery(w, q)
    expect(r2.length).toBe(10)
  })

  it('structural mutation invalidates the lazy archetype cache (more entities after add)', () => {
    const w = createWorld()
    const q = defineQuery([Position])
    expect(runQuery(w, q).length).toBe(0)
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 0, y: 0 })
    expect(runQuery(w, q).length).toBe(1)
  })

  it('component value mutation does not invalidate the archetype cache (membership unchanged)', () => {
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, Position, { x: 1, y: 1 })
    const q = defineQuery([Position])
    const before = runQuery(w, q).length
    // Mutate column value via setComponent (no archetype change)
    setComponent(w, e, Position, { x: 999, y: 999 })
    const after = runQuery(w, q).length
    expect(after).toBe(before)
  })
})

// ECS-B-01: in-loop destroyEntity (the README Quick Start pattern) must not leak
// the swap-pop sentinel. Before the per-iteration `arch.size` re-read, both
// forEachEntity loops captured `n = arch.size` up front: each in-loop destroy
// shrank arch.size and zeroed a tail row, so the loop's trailing iterations
// invoked the callback with the freed slot `e = 0` (and skipped the swapped-in
// survivor). These tests fail RED on the captured-`n` HEAD.
describe('ECS-B-01: in-loop destroy never leaks eid 0 (forEachEntity / forEachEntityIndexed)', () => {
  it('forEachEntity: destroying every visited entity never calls back with eid 0 or a dead eid', () => {
    const w = createWorld()
    const live = new Set<number>()
    for (let i = 0; i < 16; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
      live.add(e as number)
    }
    const q = defineQuery([Position])

    const seen: number[] = []
    forEachEntity(w, q, (e) => {
      seen.push(e as number)
      // Invariant (a): the reserved sentinel must never cross the boundary.
      expect(e as number).not.toBe(0)
      // Invariant (a): a callback never receives an already-destroyed eid.
      expect(live.has(e as number)).toBe(true)
      // Destroy the entity we are currently visiting (Quick Start pattern).
      destroyEntity(w, e)
      live.delete(e as number)
    })

    // Each surviving entity that was swapped into a visited row is deferred to a
    // later pass — so a single pass cannot visit all 16. The pass visits a
    // strict subset, every member of which is a real (non-zero) entity id.
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.length).toBeLessThan(16)
    expect(new Set(seen).size).toBe(seen.length) // no row visited twice
  })

  it('forEachEntityIndexed: destroying every visited entity never calls back with eid 0 or a dead eid', () => {
    const w = createWorld()
    const live = new Set<number>()
    for (let i = 0; i < 16; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
      live.add(e as number)
    }
    const q = defineQuery([Position])

    const seen: number[] = []
    forEachEntityIndexed(w, q, (e, i) => {
      seen.push(e as number)
      expect(e as number).not.toBe(0)
      // The masked index must also stay a real slot (0 is the reserved slot).
      expect(i).toBeGreaterThan(0)
      expect(live.has(e as number)).toBe(true)
      destroyEntity(w, e)
      live.delete(e as number)
    })

    expect(seen.length).toBeGreaterThan(0)
    expect(seen.length).toBeLessThan(16)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('deferred-to-next-pass: swapped-in survivors are all seen across repeated passes, never eid 0', () => {
    const w = createWorld()
    const created = new Set<number>()
    for (let i = 0; i < 16; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
      created.add(e as number)
    }
    const q = defineQuery([Position])

    // Repeatedly drain: each pass destroys what it sees; survivors come back next
    // pass. The union over all passes must equal exactly the original 16 — every
    // entity is destroyed exactly once and eid 0 never appears.
    const destroyed: number[] = []
    let guard = 0
    while (runQuery(w, q).length > 0) {
      forEachEntity(w, q, (e) => {
        expect(e as number).not.toBe(0)
        destroyEntity(w, e)
        destroyed.push(e as number)
      })
      if (++guard > 64) throw new Error('drain did not terminate')
    }
    expect(destroyed.length).toBe(16)
    expect(new Set(destroyed)).toEqual(created)
  })

  it('destroy + create interleave: callback never receives eid 0 (new-entity visibility unspecified)', () => {
    const w = createWorld()
    for (let i = 0; i < 12; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
    }
    const q = defineQuery([Position])

    // Destroy the visited entity AND spawn a fresh matching one in the same pass.
    // Whether the freshly created entity is visited this pass is unspecified, but
    // the reserved sentinel 0 must NEVER be handed to the callback.
    let spawns = 0
    forEachEntity(w, q, (e) => {
      expect(e as number).not.toBe(0)
      destroyEntity(w, e)
      if (spawns < 12) {
        const fresh = createEntity(w)
        addComponent(w, fresh, Position, { x: 99, y: 99 })
        spawns++
      }
    })
  })

  // C4: forEachEntity must index the LIVE arch.entities each iteration, not a
  // reference cached once before the loop. An archetype's `entities` array starts
  // at capacity 16; seeding exactly 16 rows fills it. A callback that creates a
  // 17th matching entity triggers ensureArchetypeCapacity → a fresh, larger
  // Uint32Array is swapped into `arch.entities`. A cached reference still points
  // at the OLD length-16 array, so the tail rows (16..) read `undefined` and the
  // sentinel leaks across the public callback boundary.
  it('C4: forEachEntity never yields undefined when an in-loop create reallocates arch.entities', () => {
    const w = createWorld()
    // Fill the Position archetype to its initial capacity (16) exactly.
    for (let i = 0; i < 16; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
    }
    const q = defineQuery([Position])

    const seen: EntityId[] = []
    let grew = false
    forEachEntity(w, q, (e) => {
      // The eid handed in must always be a live, non-sentinel EntityId.
      expect(e as number).not.toBe(0)
      expect(e).not.toBeUndefined()
      seen.push(e)
      // On the first row, grow the SAME archetype past capacity 16 so
      // ensureArchetypeCapacity reallocates arch.entities mid-iteration.
      if (!grew) {
        grew = true
        for (let k = 0; k < 8; k++) {
          const fresh = createEntity(w)
          addComponent(w, fresh, Position, { x: 100 + k, y: 100 + k })
        }
      }
    })
    // The 16 originally-present rows must all have been delivered intact.
    expect(seen.length).toBeGreaterThanOrEqual(16)
    expect(seen.every((e) => (e as number) !== 0)).toBe(true)
    expect(seen.every((e) => e !== undefined)).toBe(true)
  })

  // C4: forEachEntityIndexed has the same cached-array hazard, and additionally
  // computes `i = e & indexMask`. When the cached array's tail reads `undefined`,
  // `undefined & mask === 0`, so a bogus i=0 payload leaks alongside the bad eid.
  it('C4: forEachEntityIndexed never yields undefined eid or bogus i=0 on in-loop realloc', () => {
    const w = createWorld()
    for (let i = 0; i < 16; i++) {
      const e = createEntity(w)
      addComponent(w, e, Position, { x: i, y: i })
    }
    const q = defineQuery([Position])

    const seenE: EntityId[] = []
    const seenI: number[] = []
    let grew = false
    forEachEntityIndexed(w, q, (e, i) => {
      expect(e as number).not.toBe(0)
      expect(e).not.toBeUndefined()
      // i must be the masked slot of the real eid handed in, never a 0 produced
      // by masking `undefined` off the end of a stale backing array.
      expect(i).toBe(getEntityIndex(e as EntityId))
      seenE.push(e)
      seenI.push(i)
      if (!grew) {
        grew = true
        for (let k = 0; k < 8; k++) {
          const fresh = createEntity(w)
          addComponent(w, fresh, Position, { x: 100 + k, y: 100 + k })
        }
      }
    })
    expect(seenE.length).toBeGreaterThanOrEqual(16)
    expect(seenE.every((e) => (e as number) !== 0)).toBe(true)
    // Every delivered slot index must be a genuine masked index of its eid.
    expect(seenI.every((idx, n) => idx === getEntityIndex(seenE[n] as EntityId))).toBe(true)
  })
})

describe('query argument validation', () => {
  const Position = defineComponent({ x: Types.f32, y: Types.f32 })
  const Velocity = defineComponent({ x: Types.f32, y: Types.f32 })

  it('a raw component array is treated as defineQuery(array)', () => {
    const world = createWorld()
    const e = createEntity(world)
    addComponent(world, e, Position, { x: 0, y: 0 })
    addComponent(world, e, Velocity, { x: 1, y: 0 })
    const raw = [Position, Velocity] as unknown as Parameters<typeof runQuery>[1]
    let calls = 0
    forEachEntity(world, raw, () => {
      calls++
    })
    let indexedCalls = 0
    forEachEntityIndexed(world, raw, () => {
      indexedCalls++
    })
    expect(calls).toBe(1)
    expect(indexedCalls).toBe(1)
    expect(runQuery(world, raw)).toEqual([e])
    expect([...iterQuery(world, raw)]).toEqual([e])
    expect(queryArchetypes(world, raw).length).toBe(1)
  })

  it('a non-query value throws a TypeError instead of iterating nothing', () => {
    const world = createWorld()
    const bogus = { all: [] } as unknown as Parameters<typeof runQuery>[1]
    expect(() => forEachEntity(world, bogus, () => {})).toThrow(TypeError)
    expect(() => forEachEntityIndexed(world, bogus, () => {})).toThrow(TypeError)
    expect(() => runQuery(world, bogus)).toThrow(TypeError)
  })

  it('enterQuery / exitQuery accept a raw component array', () => {
    const A = defineTag()
    const world = createWorld()
    const entered = enterQuery([A] as unknown as Parameters<typeof enterQuery>[0])
    const exited = exitQuery([A] as unknown as Parameters<typeof exitQuery>[0])
    expect(entered).toBe(enterQuery(defineQuery([A])))
    const e = createEntity(world)
    addComponent(world, e, A)
    expect(runQuery(world, entered)).toEqual([e])
    removeComponent(world, e, A)
    expect(runQuery(world, exited)).toEqual([e])
  })

  it('enterQuery / exitQuery reject a non-Query value without caching a broken variant', () => {
    const bogus = { all: [] } as unknown as Parameters<typeof enterQuery>[0]
    expect(() => enterQuery(bogus)).toThrow(TypeError)
    // Used to succeed silently on the second call with the cached broken query.
    expect(() => enterQuery(bogus)).toThrow('aiecsjs: expected a Query')
    expect(() => exitQuery(bogus)).toThrow(TypeError)
  })

  it('forEachEntity / forEachEntityIndexed reject a non-function callback before draining', () => {
    const A = defineTag()
    const world = createWorld()
    const entered = enterQuery(defineQuery([A]))
    const e = createEntity(world)
    addComponent(world, e, A)
    const bad = 42 as unknown as () => void
    expect(() => forEachEntity(world, entered, bad)).toThrow(EcsError)
    expect(() => forEachEntityIndexed(world, entered, bad)).toThrow(
      'aiecsjs: fn must be a function',
    )
    // The enter buffer was not drained by the rejected calls.
    expect(runQuery(world, entered)).toEqual([e])
  })

  it('forEachEntityIndexed passes the column index before six column views', () => {
    const cs = Array.from({ length: 6 }, () => defineComponent({ v: Types.f32 }))
    const world = createWorld()
    createEntity(world)
    const e = createEntity(world)
    for (const c of cs) addComponent(world, e, c, { v: 1 })
    const seen: unknown[][] = []
    forEachEntityIndexed(world, defineQuery(cs), (eid, i, ...cols) => {
      seen.push([eid, i, cols.length])
    })
    forEachEntity(world, defineQuery(cs), (eid, ...cols) => {
      seen.push([eid, cols.length])
    })
    expect(seen).toEqual([
      [e, getEntityIndex(e), 6],
      [e, 6],
    ])
  })
})

describe('in-loop archetype moves visit each matching entity once per pass', () => {
  function setup() {
    const A = defineTag()
    const B = defineTag()
    const w = createWorld()
    // Make archetype {A,B} exist first so it is later in the query's archetype list.
    const pre = createEntity(w)
    addComponent(w, pre, A)
    addComponent(w, pre, B)
    destroyEntity(w, pre)
    const ents: EntityId[] = []
    for (let i = 0; i < 3; i++) {
      const e = createEntity(w)
      addComponent(w, e, A)
      ents.push(e)
    }
    return { A, B, w, ents }
  }

  it('forEachEntity: moving into an already-matching archetype neither skips nor repeats', () => {
    const { A, B, w, ents } = setup()
    const visited: number[] = []
    forEachEntity(w, defineQuery([A]), (e) => {
      visited.push(e as number)
      if (!hasComponent(w, e, B)) addComponent(w, e, B)
    })
    expect([...visited].sort((a, b) => a - b)).toEqual([...ents].sort((a, b) => a - b))
  })

  it('forEachEntityIndexed: moving into an already-matching archetype neither skips nor repeats', () => {
    const { A, B, w, ents } = setup()
    const visited: number[] = []
    forEachEntityIndexed(w, defineQuery([A]), (e, i) => {
      expect(i).toBe(getEntityIndex(e))
      visited.push(e as number)
      if (!hasComponent(w, e, B)) addComponent(w, e, B)
    })
    expect([...visited].sort((a, b) => a - b)).toEqual([...ents].sort((a, b) => a - b))
  })

  it('forEachEntity: removing a component the query does not need still visits the swapped-in entity', () => {
    const { A, B, w, ents } = setup()
    for (const e of ents) addComponent(w, e, B)
    const visited: number[] = []
    forEachEntity(w, defineQuery([A]), (e) => {
      visited.push(e as number)
      removeComponent(w, e, B)
    })
    expect([...visited].sort((a, b) => a - b)).toEqual([...ents].sort((a, b) => a - b))
  })

  it('nested passes over the same query still visit every pair', () => {
    const { A, w } = setup()
    const q = defineQuery([A])
    let pairs = 0
    forEachEntity(w, q, () => {
      forEachEntity(w, q, () => {
        pairs++
      })
    })
    expect(pairs).toBe(9)
  })
})

describe('reactive queries do not register foreign components in unrelated worlds', () => {
  it('a reactive query over components a world never uses registers nothing there', () => {
    const Big = defineComponent({ a: Types.f64, b: Types.f64 })
    enterQuery(defineQuery([Big]))
    const T = defineTag()
    const wb = createWorld({ initialCapacity: 100_000 })
    addComponent(wb, createEntity(wb), T)
    expect(getWorldState(wb).componentBitFor.has(Big.__id)).toBe(false)
  })

  it('enter/exit are still captured before the first read once the components exist', () => {
    const A = defineTag()
    const B = defineTag()
    const D = defineTag()
    const q = defineQuery({ all: [A, B], none: [D] })
    const en = enterQuery(q)
    const ex = exitQuery(q)
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, A) // B not registered in w yet: q cannot match
    addComponent(w, e, B) // enters
    addComponent(w, e, D) // exits via a none term
    expect(runQuery(w, en)).toEqual([e])
    expect(runQuery(w, ex)).toEqual([e])
  })

  it('many foreign reactive queries cannot exhaust an unrelated world maxComponents', () => {
    for (let i = 0; i < 256; i++) enterQuery(defineQuery([defineTag()]))
    const T = defineTag()
    const wb = createWorld()
    const e = createEntity(wb)
    expect(() => addComponent(wb, e, T)).not.toThrow()
  })
})

describe('forEachEntity visit stamps: growth and epoch wrap', () => {
  it('stamps survive a mid-pass capacity growth', () => {
    const A = defineTag()
    const B = defineTag()
    const w = createWorld({ initialCapacity: 4 })
    const pre = createEntity(w)
    addComponent(w, pre, A)
    addComponent(w, pre, B)
    destroyEntity(w, pre)
    const ents: EntityId[] = []
    for (let i = 0; i < 3; i++) {
      const e = createEntity(w)
      addComponent(w, e, A)
      ents.push(e)
    }
    const visited: number[] = []
    let grown = false
    forEachEntity(w, defineQuery([A]), (e) => {
      visited.push(e as number)
      if (!grown) {
        grown = true
        for (let i = 0; i < 8; i++) createEntity(w) // grows capacity past 4
      }
      if (!hasComponent(w, e, B)) addComponent(w, e, B)
    })
    expect(getWorldState(w).visitStamp.length).toBe(getWorldState(w).capacity)
    expect([...visited].sort((a, b) => a - b)).toEqual([...ents].sort((a, b) => a - b))
  })

  it('the pass stamp wraps without skipping entities', () => {
    const A = defineTag()
    const w = createWorld()
    const ents: EntityId[] = []
    for (let i = 0; i < 3; i++) {
      const e = createEntity(w)
      addComponent(w, e, A)
      ents.push(e)
    }
    const q = defineQuery([A])
    forEachEntity(w, q, () => {})
    getWorldState(w).visitEpoch = 0xffffffff
    const visited: number[] = []
    forEachEntity(w, q, (e) => visited.push(e as number))
    expect(visited).toEqual(ents)
    expect(getWorldState(w).visitEpoch).toBe(1)
  })
})

describe('reactive queries with any terms register once an any component exists', () => {
  it('enter fires when the first any component is added', () => {
    const A = defineTag()
    const X = defineTag()
    const Y = defineTag()
    const en = enterQuery(defineQuery({ all: [A], any: [X, Y] }))
    const w = createWorld()
    const e = createEntity(w)
    addComponent(w, e, A) // no any component registered in w yet: cannot match
    expect(getWorldState(w).componentBitFor.has(X.__id)).toBe(false)
    addComponent(w, e, X)
    expect(runQuery(w, en)).toEqual([e])
  })

  it('defineQuery rejects non-object descriptors and non-array term lists with TypeError', () => {
    for (const bad of [null, undefined, 123, 'A', true, { all: 123 }, { any: {} }, { none: 'x' }]) {
      expect(() => defineQuery(bad as never)).toThrow(TypeError)
      expect(() => defineQuery(bad as never)).toThrow(/^aiecsjs: defineQuery /)
    }
  })
})
