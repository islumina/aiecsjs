# 移轉指引

[English](MIGRATION.md) | [繁體中文](MIGRATION_ZHTW.md)

從其他 JavaScript ECS 函式庫切換到 `aiecsjs` 的具體名稱對照與心態調整筆記，以及 [aiecsjs 版本之間的升級說明](#升級-aiecsjs)。

## 從 bitECS 0.4 移轉

bitECS 與 aiecsjs 共享最多 DNA：都是函式式、都用 TypedArray 欄位、都用 `pipe` 組合系統。差異雖真實但不大。

### 名稱對照

| bitECS 0.4 | aiecsjs 0.1 |
|---|---|
| `createWorld()` | `createWorld()` |
| `defineComponent({ x: Types.f32 })` | `defineComponent({ x: Types.f32 })` |
| `addComponent(world, Comp, eid)` | `addComponent(world, eid, Comp, init?)` ← **參數順序！** |
| `removeComponent(world, Comp, eid)` | `removeComponent(world, eid, Comp)` |
| `hasComponent(world, Comp, eid)` | `hasComponent(world, eid, Comp)` |
| `addEntity(world)` | `createEntity(world)` |
| `removeEntity(world, eid)` | `destroyEntity(world, eid)` |
| `defineQuery([Comp])(world)` | `forEachEntity(world, defineQuery([Comp]), fn)` |
| `enterQuery(query)` | `enterQuery(defineQuery([...]))`（無 `world` 參數） |
| `exitQuery(query)` | `exitQuery(defineQuery([...]))` |
| `Not(Comp)` | `defineQuery({ all: [...], none: [Comp] })` |
| `pipe(s1, s2)(world)` | `pipe(s1, s2)(world, ctx)`（ctx 會被串接） |
| `defineSerializer(...)` | `createDeltaSerializer(world, { components })` |
| `createRelation(...)` | `defineRelation(...)`（目標 0.2） |
| `withVersioning(bits)` | `createWorld({ indexBits, generationBits })` |
| `observe(world, query, ...)` | `observe(world, query, event, handler)` |

### 心態調整

**儲存模型。** bitECS 用每元件 SparseSet + bitmask。aiecsjs 用 archetype 表格。效能特性不同：

- 每幀 add/remove 一個 tag 在 **bitECS 較便宜**（sparse set O(1) toggle）。
- 對 1 萬實體做熱查詢迭代在 **aiecsjs 較便宜**（連續 archetype 欄位）。
- 經常切換的 tag，請改用穩定元件內的 `boolean` 欄位，不要 `add`/`removeComponent`。

**參數順序。** 移植時最常出 bug 的點：

```ts
// bitECS:
addComponent(world, Position, eid)

// aiecsjs:
addComponent(world, eid, Position, { x: 0, y: 0 })
```

aiecsjs 順序為 `(world, eid, component, init)` — 實體在前，因為它才是操作主體。

**查詢迭代。** bitECS 是 query 呼叫直接回傳實體陣列。aiecsjs 將定義與執行分離：

```ts
// bitECS:
const movers = defineQuery([Position, Velocity])
const eids = movers(world)
for (let i = 0; i < eids.length; i++) {
  const e = eids[i]
  Position.x[e] += Velocity.x[e]
}

// aiecsjs:
const movers = defineQuery([Position, Velocity])
forEachEntity(world, movers, (e, pos, vel) => {
  const i = getEntityIndex(e)   // `e` 是封裝後的 EntityId，不是欄位索引
  pos.x[i] += vel.x[i]
})
```

aiecsjs 寫法較短，且 callback 內可取得欄位 view。注意與 bitECS 的關鍵差異：bitECS 的 query 直接回傳實體索引，`Position.x[eid]` 可直接索引欄位；aiecsjs 的 callback `e` 是**封裝後的 `EntityId`**（索引 + 世代），因此請以 `getEntityIndex(e)` 索引欄位 —— 封裝後的 id 只有在 slot 尚未被回收前才等於索引。

**實體版本控制。** 兩者都支援。bitECS 透過 `withVersioning(bits)`；aiecsjs 直接在 `WorldOptions` 中取 `indexBits` 與 `generationBits`。

```ts
// bitECS:
const world = createWorld(withVersioning(8))

// aiecsjs:
const world = createWorld({ indexBits: 24, generationBits: 8 })
```

### 系統移植範例

bitECS:
```ts
const movementSystem = (world) => {
  const ents = movers(world)
  for (let i = 0; i < ents.length; i++) {
    const eid = ents[i]
    Position.x[eid] += Velocity.x[eid]
    Position.y[eid] += Velocity.y[eid]
  }
  return world
}
```

aiecsjs:
```ts
const movementSystem = (world, dt = 1) => {
  forEachEntityIndexed(world, movers, (e, i, pos, vel) => {
    pos.x[i] += vel.x[i] * dt   // `i` 是安全的欄位索引
    pos.y[i] += vel.y[i] * dt
  })
  return world
}
```

## 從 miniplex 移轉

miniplex 是 OO 且以實體 shape 為主；aiecsjs 是函式式且以元件宣告為主。移植需要一點心態調整，但若你需要 TypedArray 效能或多執行緒支援就值得。

### 名稱對照

| miniplex 2.0 | aiecsjs 0.1 |
|---|---|
| `const world = new World<Entity>()` | `const world = createWorld()` |
| `world.add({ position: {x, y}, velocity: {x, y} })` | `createEntity` + 多次 `addComponent` |
| `world.with('position', 'velocity')` | `defineQuery([Position, Velocity])` |
| `world.archetype('position', 'velocity')` | `defineQuery([Position, Velocity])` |
| `query.entities` | `runQuery(world, query)` |
| `for (const e of query)` | `forEachEntity(world, query, fn)` |
| `query.onEntityAdded.add(fn)` | `enterQuery(query)` + 在系統內 observe |
| `query.onEntityRemoved.add(fn)` | `exitQuery(query)` |
| `world.remove(entity)` | `destroyEntity(world, eid)` |
| `world.queue.add(...)`、`world.queue.flush()` | `withCommandBuffer(world, cb => cb.create() ...)` |
| `world.where(predicate)` | （在 `forEachEntity` callback 內過濾） |
| `<Entities of={query}>`（miniplex-react） | （尚未支援，見 roadmap） |

### 心態調整

**元件需預先宣告。** miniplex 中，元件是你賦值就存在的物件屬性名。aiecsjs 中，元件必須先宣告：

```ts
// miniplex:
const e = world.add({ position: { x: 0, y: 0 }, velocity: { x: 1, y: 0 } })

// aiecsjs:
const Position = defineComponent({ x: Types.f32, y: Types.f32 })
const Velocity = defineComponent({ x: Types.f32, y: Types.f32 })
const e = createEntity(world)
addComponent(world, e, Position, { x: 0, y: 0 })
addComponent(world, e, Velocity, { x: 1, y: 0 })
```

收益是 可快速迭代的 TypedArray 欄位。代價是元件需要事先宣告。

**異質參考。** 若 miniplex 實體有 `mesh: THREE.Mesh` 屬性，aiecsjs 中請用 `defineObjectComponent`：

```ts
const MeshRef = defineObjectComponent<{ mesh: THREE.Mesh | null }>(() => ({ mesh: null }))
addComponent(world, e, MeshRef, { mesh: someMesh })
```

Mesh 參照屬於建立它的執行緒。若另一個執行緒也需要這個 mesh，請儲存可供重建參照的識別碼。

**iteration callback vs. iterator。** miniplex 的 `for (const e of query)` 方便但每幀分配 iterator。`forEachEntityIndexed(world, query, fn)` 是熱路徑（且提供安全的欄位索引 `i`）；只需要 `EntityId` 時用 `forEachEntity`，只有需要 `for...of` 語義時才使用 `iterQuery`。

### 系統移植範例

miniplex:
```ts
const movement = (dt: number) => {
  for (const e of world.with('position', 'velocity')) {
    e.position.x += e.velocity.x * dt
    e.position.y += e.velocity.y * dt
  }
}
```

aiecsjs:
```ts
const movers = defineQuery([Position, Velocity])
const movement = (world, dt) => {
  forEachEntityIndexed(world, movers, (e, i, pos, vel) => {
    pos.x[i] += vel.x[i] * dt   // `i` 是安全的欄位索引
    pos.y[i] += vel.y[i] * dt
  })
  return world
}
```

## 從 ECSY 移轉

ECSY 已[封存](https://github.com/ecsyjs/ecsy)（2025 年 4 月）。移轉到 aiecsjs 並不困難，因為兩者皆為 archetype-style。ECSY 的 OO 慣用可直接對應到 aiecsjs 的函式式 API。

### 名稱對照

| ECSY | aiecsjs 0.1 |
|---|---|
| `class C extends Component { static schema = { x: { type: Types.Number } } }` | `defineComponent({ x: Types.f64 })` |
| `class Tag extends TagComponent {}` | `defineTag()` |
| `class S extends System { static queries = { foo: { components: [...] } }; execute(dt) { this.queries.foo.results.forEach(...) } }` | `const fooQ = defineQuery([...])`；`const S = (world, dt) => { forEachEntity(world, fooQ, fn); return world }` |
| `world.registerComponent(C)` | （在 `defineComponent` 時自動完成） |
| `world.registerSystem(S)` | （無 — `pipe` 決定順序） |
| `world.execute(dt, time)` | `tick(world, dt)`，其中 `tick = pipe(S1, S2, ...)` |
| `world.createEntity()` | `createEntity(world)` |
| `entity.addComponent(C, data)` | `addComponent(world, eid, C, data)` |
| `entity.removeComponent(C)` | `removeComponent(world, eid, C)` |
| `entity.getComponent(C)` | `getComponent(world, eid, C)` |
| `entity.getMutableComponent(C)` | `getComponent(world, eid, C)`（aiecsjs 永遠是可變的） |
| `queries.foo.added` | `enterQuery(fooQ)` |
| `queries.foo.removed` | `exitQuery(fooQ)` |
| `queries.foo.changed` | （用 `onSet` observer 或自行追蹤） |

### 心態調整

**不用寫 `class System`。** 系統是函式不是 class。捨棄 `extends System`、`execute`、`static queries` — 在模組頂層定義 query，並傳給 `forEachEntity`。

```ts
// ECSY:
class MovementSystem extends System {
  static queries = { movers: { components: [Position, Velocity] } }
  execute(dt: number) {
    this.queries.movers.results.forEach((e) => {
      const pos = e.getMutableComponent(Position)
      const vel = e.getComponent(Velocity)
      pos.x += vel.x * dt
      pos.y += vel.y * dt
    })
  }
}
world.registerSystem(MovementSystem)
world.execute(1/60)
```

```ts
// aiecsjs:
const movers = defineQuery([Position, Velocity])
const movement = (world, dt) => {
  forEachEntityIndexed(world, movers, (e, i, pos, vel) => {
    pos.x[i] += vel.x[i] * dt   // `i` 是安全的欄位索引
    pos.y[i] += vel.y[i] * dt
  })
  return world
}
const tick = pipe(movement)
tick(world, 1/60)
```

**SoA 欄位 vs. 元件實例。** ECSY 元件是 class 實例，欄位如 `pos.x`。aiecsjs SoA 元件是以實體**索引**索引的欄位對應表。請優先使用 `forEachEntityIndexed`，其 `(e, i, ...cols)` callback 直接提供正確的索引 `i`（`pos.x[i]`）—— 封裝後的 `e` 不是欄位偏移，slot 被回收後就與索引不同。若使用原始的 `forEachEntity` 形式，請以 `getEntityIndex(e)` 取得：`pos.x[getEntityIndex(e)]`。

**沒有 `priority` 或排程 DSL。** aiecsjs 系統以 `pipe()` 順序執行。若你依賴 ECSY 的 `priority` 排序，直接把 pipe 順序寫對即可。

**`Types.Number` → `Types.f64`（或 `f32`）。** ECSY 的數值型別為雙精度；aiecsjs 讓你選擇寬度。一般遊戲資料用 `f32`，真的需要才用 `f64`。

## 移轉常見陷阱（任一函式庫）

1. **忘了用 `pipe(...)` 串系統** — 手動逐一呼叫各系統卻沒把 world 參考帶過去。請用 `pipe` 串好，再 `tick(world, ctx)`。
2. **在系統內呼叫 `defineComponent`** — 元件是 identity-based，必須是 module-level 常數。
3. **快取 `getComponent()` 回傳值** — 實體 archetype 改變後該 view 已失效。每幀請重新取得。
4. **對 `runQuery` 結果用 `for...of` 迭代** — `runQuery` 每次呼叫都分配陣列。熱路徑請改用 `forEachEntityIndexed`（只需要 `EntityId` 時用 `forEachEntity`）。
   - **以封裝後的 `EntityId` 索引欄位** — `pos.x[e]` 在 slot 被回收後會損毀。`forEachEntityIndexed` 的 `(e, i, ...cols)` callback 直接提供安全索引 `i`；使用 `forEachEntity` 時請用 `getEntityIndex(e)`。
5. **預期 Worker 的修改會同步到來源 world。** Worker 快照會複製 SoA 數值與相容於 JSON 的 AoS 資料。後續的修改需要另送快照。

## 升級 aiecsjs

### 0.8.0 -> 1.0.0

**已移除 `destroyWorld`。** 請改用 `disposeWorld`，參數與行為完全相同。它從 0.2.0 起就存在，因此可以在升級前先改名：

```ts
import { disposeWorld } from "aiecsjs"
disposeWorld(world)
```

### 0.6.0 -> 0.7.0

1. **`EntityRef.epoch` 現為必填欄位。** `resetWorld` 會遞增 world 的 epoch，確保 reset 前取得的 ref 不會解析到重用相同封裝 `EntityId` 與世代 0 的新實體。使用 `refOf`、`deref` 與 `aliveRef` 的程式碼不需修改；只有手動建立 `EntityRef` 物件字面值（例如單元測試）的程式碼需要補上 `readonly epoch: number`（全新 world 起始為 `0`）。
2. **Node.js 最低版本提升至 `>=22.0.0`（原為 `>=18.0.0`）。** Node 18 與 20 已達生命週期終點（EOL）；CI 現於 Node 22、24 與 26 執行。瀏覽器端使用者不受影響。0.7.4 之後的版本重新接受 Node 18 與 20。

### 0.5.x -> 0.6.0 snapshots

0.6.0 寫出 snapshot format 2。format 2 snapshot 帶有一張它所用到的 component 表，載入端透過這張表把資料對應到 component，不再信任建立順序 id。在 0.5.x，若載入端以不同順序定義 component，資料會在沒有任何錯誤的情況下被寫進錯的 component。

1. **為每個要存檔的 component 指定穩定的 key。** key 必須是非空字串，且在同一行程中不可重複：

   ```ts
   const Position = defineComponent({ x: Types.f32, y: Types.f32 }, { key: "position" })
   const Player = defineTag({ key: "player" })
   const Inventory = defineObjectComponent(() => ({ items: [] }), { key: "inventory" })
   ```

   有 key 的 component 依 key 對應，因此定義順序不再重要。沒有 key 的 component 仍依建立順序 id 對應，但現在會檢查 kind 與 SoA 欄位。

2. **處理新的載入錯誤。** `fromJSON`、`deserializeWorld`、delta `apply()`、`adoptSnapshot` 與 `attachWorld` 會在建立或寫入任何東西之前檢查所有 component，並在下列情況丟出 `EcsError`：
   - 載入端的行程沒有定義某個 component。傳入 `{ onUnknownComponent: "skip" }` 可略過它的資料並載入其餘部分；
   - component 的 kind 或 SoA 欄位（名稱、型別、向量長度、宣告順序）與 snapshot 不符。這種情況一律丟出錯誤；
   - snapshot 不是 format 2（見第 3 步）。

3. **將 0.5.x snapshot 轉換一次。** 0.5.x 的 JSON snapshot 沒有 `formatVersion`，0.5.x 的二進位 snapshot 或 worker meta 的 format version 為 1。兩者都會被拒絕，並丟出 `EcsError: aiecsjs: format version 1 not supported`。要轉換時，以 best-effort 模式載入（依 id 對應並檢查 kind，與 0.5.x 相同），再重新存檔：

   ```ts
   const world = deserializeWorld(oldBytes, { onUnknownVersion: "best-effort" })
   const newBytes = serializeWorld(world) // format 2
   ```

   best-effort 模式仍有舊的 id 順序風險，請在與寫出該 snapshot 時相同 component 定義順序的環境中執行。

4. **更新手寫的 snapshot。** 自行組出 `WorldSnapshot` 物件的程式碼，必須加上 `formatVersion: 2`，並為 entity 用到的每個 component id 加入 `components` 表項目（`id`、`key`、`kind`、`fields`）。

其他 0.6.0 破壞性變更（relation 存活檢查、整數 world 選項、唯讀 world 的 `resetWorld`、callback 驗證），請見 [CHANGELOG](../CHANGELOG.md) 的「Breaking」清單。

