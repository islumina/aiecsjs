import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLoop } from '../src/loop.js'

it('stop cancels animation frame handle zero exactly once', async () => {
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  vi.resetModules()
  try {
    const { createLoop } = await import('../src/loop.js')
    const loop = createLoop({ onUpdate() {} })
    loop.start()
    loop.stop()
    loop.stop()
    expect(cancel.mock.calls).toEqual([[0]])
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

// Loop runs on RAF when available, falling back to setTimeout(16). In Node
// (vitest default), RAF is undefined so we mock setTimeout via fake timers.
// This makes the previous wall-clock setTimeout(50) tests deterministic.

describe('loop (fake-timer driven)', () => {
  beforeEach(() => {
    // Fake everything that loop.ts touches for time. `now()` uses
    // `performance.now()` when available, so it must be mocked too.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('start / stop is idempotent', () => {
    const loop = createLoop({ fixed: 1 / 60, onUpdate: () => {} })
    loop.start()
    loop.start()
    loop.stop()
    loop.stop()
    expect(true).toBe(true)
  })

  it('onUpdate fires with the configured fixed dt across multiple ticks', () => {
    let count = 0
    let totalDt = 0
    const loop = createLoop({
      fixed: 0.05, // 50 ms per step
      maxSubSteps: 50,
      onUpdate: (dt) => {
        count++
        totalDt += dt
      },
    })
    loop.start()
    // Advance ~250 ms of simulated time. Each setTimeout fires every 16 ms.
    vi.advanceTimersByTime(250)
    loop.stop()
    expect(count).toBeGreaterThan(0)
    // dt is always the fixed step
    expect(totalDt).toBeCloseTo(count * 0.05, 5)
  })

  it('onRender receives an alpha in [0, 1)', () => {
    const seen: number[] = []
    const loop = createLoop({
      fixed: 0.05,
      onUpdate: () => {},
      onRender: (alpha) => seen.push(alpha),
    })
    loop.start()
    vi.advanceTimersByTime(200)
    loop.stop()
    expect(seen.length).toBeGreaterThan(0)
    for (const a of seen) {
      expect(a).toBeGreaterThanOrEqual(0)
      expect(a).toBeLessThan(1)
    }
  })

  it('maxSubSteps caps the catch-up steps per frame', () => {
    let count = 0
    const loop = createLoop({
      fixed: 0.001,
      maxSubSteps: 5,
      onUpdate: () => {
        count++
      },
    })
    loop.start()
    // 500 ms of simulated time at 1 ms steps would call onUpdate 500 times if uncapped.
    // With maxSubSteps=5 per frame and ~31 frames in 500 ms (16 ms each), expect ~155 max.
    vi.advanceTimersByTime(500)
    loop.stop()
    expect(count).toBeLessThan(500)
  })

  it('stop halts further onUpdate even with more time advancement', () => {
    let count = 0
    const loop = createLoop({
      fixed: 0.05,
      onUpdate: () => {
        count++
      },
    })
    loop.start()
    vi.advanceTimersByTime(200)
    const snapshot = count
    loop.stop()
    vi.advanceTimersByTime(500)
    expect(count).toBe(snapshot)
  })

  it('stop() inside onRender then start() leaves a single tick chain', () => {
    let renders = 0
    let first = true
    const loop = createLoop({
      fixed: 1 / 60,
      onUpdate() {},
      onRender() {
        renders++
        if (first) {
          first = false
          loop.stop()
        }
      },
    })
    loop.start()
    vi.advanceTimersByTime(16)
    expect(renders).toBe(1)
    loop.start()
    renders = 0
    vi.advanceTimersByTime(160)
    expect(renders).toBeLessThanOrEqual(11)
    loop.stop()
  })

  it('stop() inside onUpdate halts the remaining substeps and the render', () => {
    let updates = 0
    let renders = 0
    const loop = createLoop({
      fixed: 0.01,
      maxSubSteps: 5,
      onUpdate() {
        updates++
        loop.stop()
      },
      onRender() {
        renders++
      },
    })
    loop.start()
    vi.advanceTimersByTime(100)
    expect(updates).toBe(1)
    expect(renders).toBe(0)
  })

  it('stop() + start() inside onUpdate never yields a negative alpha', () => {
    const alphas: number[] = []
    let restarted = false
    const loop = createLoop({
      fixed: 0.01,
      maxSubSteps: 5,
      onUpdate() {
        if (!restarted) {
          restarted = true
          loop.stop()
          loop.start()
        }
      },
      onRender(a) {
        alphas.push(a)
      },
    })
    loop.start()
    vi.advanceTimersByTime(100)
    loop.stop()
    expect(alphas.length).toBeGreaterThan(0)
    expect(alphas.every((a) => a >= 0)).toBe(true)
  })

  it("a first-tick timestamp earlier than start()'s sample never drives alpha negative", () => {
    // start() seeds lastT from performance.now(), but the environment's first
    // rAF/tick callback can hand back an earlier frame-begin timestamp (e.g.
    // rAF batches to the start of the frame that was already in flight when
    // start() ran). Simulate that by making performance.now() go backwards
    // between the sample start() takes and the first tick's timestamp.
    const nowSpy = vi.spyOn(performance, 'now')
    nowSpy.mockReturnValueOnce(2000) // start(): lastT = 2000
    nowSpy.mockReturnValueOnce(1995) // first tick: t = 1995 (before lastT)
    nowSpy.mockReturnValue(2011) // every later call advances normally

    const alphas: number[] = []
    const loop = createLoop({
      fixed: 1 / 60,
      onUpdate: () => {},
      onRender: (alpha) => alphas.push(alpha),
    })
    loop.start()
    vi.advanceTimersByTime(16) // fire the first tick
    loop.stop()
    nowSpy.mockRestore()

    expect(alphas.length).toBeGreaterThan(0)
    expect(alphas.every((a) => a >= 0)).toBe(true)
  })
})

// createLoop validates before scheduling anything. aiecsjs/loop exports no error
// class, so misuse throws built-in TypeError / RangeError with the prefix.
describe('createLoop argument validation', () => {
  type Opts = Parameters<typeof createLoop>[0]
  const onUpdate = () => {}

  it('a missing or non-object options argument throws TypeError', () => {
    expect(() => createLoop(undefined as unknown as Opts)).toThrow(TypeError)
    expect(() => createLoop(null as unknown as Opts)).toThrow('aiecsjs: options must be an object')
  })

  it('a non-function onUpdate / onRender throws TypeError', () => {
    expect(() => createLoop({} as Opts)).toThrow('aiecsjs: onUpdate must be a function')
    expect(() => createLoop({ onUpdate, onRender: 1 } as unknown as Opts)).toThrow(
      'aiecsjs: onRender must be a function',
    )
    expect(() => createLoop({ onUpdate, onRender: undefined } as unknown as Opts)).not.toThrow()
  })

  it('fixed must be a finite number > 0', () => {
    for (const fixed of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1' as unknown as number]) {
      expect(() => createLoop({ onUpdate, fixed })).toThrow(RangeError)
      expect(() => createLoop({ onUpdate, fixed })).toThrow(
        'aiecsjs: fixed must be a finite number > 0',
      )
    }
  })

  it('maxSubSteps must be a finite number >= 1', () => {
    for (const maxSubSteps of [0, 0.5, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createLoop({ onUpdate, maxSubSteps })).toThrow(RangeError)
    }
    expect(() => createLoop({ onUpdate, maxSubSteps: 1 })).not.toThrow()
  })
})
