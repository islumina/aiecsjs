# aiecsjs

TypeScript-first archetype ECS，提供 TypedArray SoA component、command buffer、relations、serialization，以及 SAB-ready snapshot transport。

> **狀態：1.0.0 - 穩定核心。** Root ECS API 穩定；`aiecsjs/worker` 與 `createDeltaSerializer` 為實驗性。1.0.0 移除 `destroyWorld`，請見[移轉指引](docs/MIGRATION_ZHTW.md)。

## 安裝

```bash
pnpm add aiecsjs
```

```ts
import {
  Types,
  addComponent,
  createEntity,
  createWorld,
  defineComponent,
  defineQuery,
  forEachEntityIndexed,
} from "aiecsjs";
```

## 快速開始

```ts
const Position = defineComponent({ x: Types.f32, y: Types.f32 });
const Velocity = defineComponent({ x: Types.f32, y: Types.f32 });

const world = createWorld({ initialCapacity: 1024 });
const e = createEntity(world);
addComponent(world, e, Position, { x: 0, y: 0 });
addComponent(world, e, Velocity, { x: 1, y: 0 });

// SoA columns are TypedArrays; index them with `i`, the entity's slot index.
const movers = defineQuery([Position, Velocity]);
forEachEntityIndexed(world, movers, (entity, i, pos, vel) => {
  pos.x[i] += vel.x[i];
  pos.y[i] += vel.y[i];
});
```

marker component 用 `defineTag()`；需要物件參照而非 TypedArray storage 時用 `defineObjectComponent()`。SoA 欄位是 TypedArray，請用 slot 索引 `i` 存取；不要用封裝後的 `entity` id 索引欄位，slot 被回收後它就不再等於 slot 索引。

## Public Surface

| Import | 用途 |
| --- | --- |
| `aiecsjs` | World/entity/component/query/system helpers、`Types`、refs、errors、`VERSION`。 |
| `aiecsjs/loop` | `createLoop()` 固定步進 loop helper。 |
| `aiecsjs/commands` | `createCommandBuffer()`、`flush()`、`withCommandBuffer()`，用於延後 structural changes。 |
| `aiecsjs/observers` | `onAdd`、`onRemove`、`onSet`、`observe`。 |
| `aiecsjs/serialize` | Binary/JSON world snapshot，以及實驗性的 delta serializer。 |
| `aiecsjs/worker` | 實驗性。worker snapshot 的 transfer / adopt / attach helpers。 |
| `aiecsjs/relations` | `defineRelation`、`ChildOf` 與 relation add/remove/read helpers。 |

## Snapshot

`toJSON` / `serializeWorld` 會寫出 snapshot format 2：entity 資料，加上這些資料用到的 component 表（穩定 key、kind、SoA 欄位）。請為每個要存檔的 component 指定 `key`，載入端就能以任意順序定義 component：

```ts
const Position = defineComponent({ x: Types.f32, y: Types.f32 }, { key: "position" });
const Player = defineTag({ key: "player" });

const bytes = serializeWorld(world); // aiecsjs/serialize
const restored = deserializeWorld(bytes); // or fromJSON(toJSON(world))
```

- 載入時會先解析所有 component，再建立 world：有 key 的依 key 對應，沒有 key 的依建立順序 id 對應。component 在目前行程中未定義時丟出 `EcsError`（傳入 `onUnknownComponent: "skip"` 可略過該 component 的資料）；kind 或 SoA 欄位不符時也丟出 `EcsError`。
- 0.5.x snapshot 預設以 `EcsError` 拒絕；`{ onUnknownVersion: "best-effort" }` 會依 id 載入並檢查 kind。請見 [0.5.x -> 0.6.0 snapshots](docs/MIGRATION_ZHTW.md#05x---060-snapshots)。
- SoA 欄位中的 `Infinity`、`-Infinity` 與 `NaN` 在兩種 round-trip 都會保留；二進位格式把它們寫成字串 `"Infinity"` / `"-Infinity"` / `"NaN"`。二進位格式中的 AoS 資料是一般 JSON，其中的非有限數會變成 `null`。
- 還原後的 entity 依 snapshot 順序取得新 id（slot 範圍中的空洞會被補齊），因此存在 component 資料中的 EntityId 不會重新對應。Delta `apply()` 會保留 slot 索引。
- 任何 snapshot（JSON、二進位、delta、worker）都不會儲存 relation 及其資料。若要還原，請把兩端 entity 各自的固定 id 存進 component。完整還原後，先建立這些 id 與新 entity id 的對照表，再逐一呼叫 `addRelation`。Delta `apply()` 不會更動目標 world 既有的 relation。

## Relations

```ts
import { ChildOf, addRelation, getRelationTargets } from "aiecsjs/relations";

addRelation(world, child, ChildOf, parent);
getRelationTargets(world, child, ChildOf); // [parent]
```

- `addRelation` 在 source 或 target 已不存在時丟出 `EcsError`，與 `addComponent` 一致。呼叫 `getRelationTargets` 或 `getRelationData` 前，請先用 `entityExists` 檢查快取的 id，因為兩者讀取的都是目前占用該槽位的 entity 關係。
- `destroyEntity` 與 `resetWorld` 會移除被刪除 entity 的所有 edge；`removeRelation` 對已不存在的端點不做任何事。

## 錯誤

- `initialCapacity`、`maxEntities`、`indexBits` 或 `generationBits` 不是整數時，`createWorld` 會丟出 `EcsError`。保留選項 `bufferByteOffset` 目前沒有作用。
- 未知的 component、無效的 component key 或不是函式的 callback（observer handler、`forEachEntity`、`withCommandBuffer`、`pipe` system、AoS factory）都會在該次呼叫做任何變更前丟出 `EcsError`（訊息為 `aiecsjs: ...`）。對已不存在的 entity 呼叫 `addComponent`、`setComponent` 與 `addRelation` 也是如此。若指令在 `flush()` 期間失敗，已套用的變更會保留，該輪剩餘的指令會捨棄。
- 物件 component 的 factory 不應銷毀 entity 或重設 world。若 factory 重設 world 或回傳時目標 entity 已不存在，這次新增會直接略過，不丟出錯誤，也不發出 `onAdd` 或查詢通知。透過 `setComponent` 或 `flush()` 新增時也一樣。重設後即使新 entity 沿用相同的 id，也不會收到這次新增的 component。若未重設 world，同一次 `flush()` 中，後續新增指令執行時若該 id 已不存在，仍會丟出 `EcsError`。未重設時重複使用 id 的情況請見 [STABILITY.md](STABILITY.md)。
- `removeComponent`、`destroyEntity` 與 `removeRelation` 會忽略已不存在的 entity。`refOf` 遇到已不存在的 entity 會丟出 `EntityNotAliveError`。
- snapshot 驗證失敗時會丟出 `EcsError`。若 `structuredClone` 無法複製 AoS 資料，會丟出 `DataCloneError`。
- 由 `attachWorld(buffer, { readOnly: true })` 取得的 world 會以 `EcsError` 拒絕所有 mutator：`createEntity`、`destroyEntity`、`addComponent`、`removeComponent`、`setComponent`、`resetWorld`、`addRelation`、`removeRelation` 與 delta `apply()`。
- `defineComponent` 欄位宣告錯誤會丟出 `TypeError`。執行時，query 函式接受 Query 或 component 陣列，其他輸入會丟出 `TypeError`。`createLoop`（`aiecsjs/loop` 沒有錯誤類別）會丟出 `TypeError` / `RangeError`。

## 注意事項

- `resetWorld` 會取消尚未完成的動作。`flush()` 會略過重設前排入的指令；若 handler 在 `removeComponent` 或 `destroyEntity` 途中重設 world，該次呼叫會就此停止。沿用相同 id 的新 entity 不受影響。
- `resetWorld` 會讓既有的 entity ref 失效，即使新 entity 的 id 相同也一樣。在同一個 epoch 內，同一個 slot 每回收 `2^generationBits` 次（預設 256 次），generation 就會回繞，舊 ref 可能再次指向有效的 entity。若持有 ref 期間 slot 可能回收這麼多次，可透過 `createWorld({ indexBits, generationBits })` 調高 `generationBits`，並維持 `indexBits + generationBits <= 32`。

- Query loop 期間可以 structural mutation，但在 system 內 add/remove/destroy entity 時建議用 `withCommandBuffer()`。
- Reactive query buffers 在 drain 前沒有上限。請每 frame 或每 event tick poll 並清空。
- Query 在整個行程中共用快取；structural change 會走訪所有參照到該 component 的 reactive（enter/exit）source query，不論它由哪個 world 註冊。
- Exclusive relation cleanup 的 exclusive-slot reverse index 部分在 destroy 時為 `O(incoming)`，但每次 destroy 仍會掃過所有 relation 的 `data` payload sources 與 `outgoing`（非 exclusive）edge lists——整體成本是 `O(incoming + data sources + outgoing sources)`（跨所有 relations 加總），即使該 entity 根本沒有任何 relation 也一樣。
- Serialization restore capacity 有安全 clamp，但不可信 snapshot 仍應視為 hostile input。
- Worker/SAB helper 取決於環境。瀏覽器中請 feature-detect `SharedArrayBuffer` 與 cross-origin isolation。
- `pnpm lint` 目前回報 84 個 `noExplicitAny` warnings，多數是測試中的轉型，另有公開的 query callback 型別；不阻擋 release。

## AI Context

- 給 AI agent 的短指南：[`llms.txt`](llms.txt)
- 完整生成內容：[`llms-full.txt`](llms-full.txt)
- 穩定度契約：[`STABILITY.md`](STABILITY.md)
- 目前 review backlog：[`REVIEW.md`](REVIEW.md)
- 版本紀錄：[`CHANGELOG.md`](CHANGELOG.md)

## License

MIT
