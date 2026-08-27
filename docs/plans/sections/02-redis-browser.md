# 02 — Redis 浏览器(Key 面板恢复、集合分页、写入正确性、CLI 防护)

> 本章覆盖 Redis 浏览器面板(webview)与 `RedisClient` 后端的功能修复与补全。
> **不含 MCP 相关内容**(见独立章节)。
>
> 任务编号:`TASK-RD-01` ~ `TASK-RD-08`。按编号顺序实施;各任务的 `Depends-on` 标明了硬依赖,其余可并行。

---

## 0. 代码地图(基于 main 当前实现)

| 层 | 文件 | 职责 |
|---|---|---|
| 后端驱动 | `src/db/RedisClient.ts` | 全部 Redis 命令封装:`scanKeys` / `scanAllKeys` / `getKey`(内部 `readKeyValue`)/ `setKey` / `setTtl` / `deleteKey` / `xadd` / `xrange` / `publish` / `getSlowLogs` / `executeRawCommand` / `parseCommandTokens` / 各 `truncate*` 辅助函数。`REDIS_VALUE_MAX_BYTES = 256 * 1024`。 |
| 类型 | `src/db/redisTypes.ts` | `RedisKeyDetail`(`key/type/value/ttl/truncated/display/byteLength`)、`RedisScanResult`、`RedisValueType` 等。 |
| 面板宿主 | `src/webview/RedisBrowserPanel.ts` | webview 消息路由(`onDidReceiveMessage` 内按 `message.type` 分发)、`activePanels` 复用、`postError`。 |
| 连接池 | `src/db/ConnectionService.ts` | `withRedis(connectionId, fn, overrides?)`,通过 `attachPooledRedis` 把池化 `Redis` 实例挂到 `options.redis` + `options.pooledDatabase`;`RedisClient.connect()` 在 `pooledDatabase === dbIndex` 时**直接复用池连接**。 |
| Webview 视图 | `webview/views/RedisBrowser.vue` | 四个 tab(browser / pubsub / slowlog / cli)。**browser tab 当前只有 detail-panel,没有 key 列表**(见 TASK-RD-01)。 |
| Webview 状态 | `webview/stores/redisBrowser.ts` | Pinia store:`keys/cursor/pattern/keyTree/viewMode/expandedFolders/databases/currentDb/detail` 及 `applyScanResult/applyKeyDetail` 等 action。 |
| 树组件 | `webview/components/redis/RedisKeyTreeNodeItem.vue` | 递归 key 树节点,props `node/depth/selectedKey/expandedFolders`,事件 `selectKey/toggleFolder`。**已被 RedisBrowser.vue import 但模板中未使用**。 |
| key 树构建 | `webview/utils/redisKeyTree.ts` / `src/db/redisKeyTree.ts` | `buildRedisKeyTree(keys, separator=':')`。 |
| 侧边树 | `src/tree/ConnectionsTreeProvider.ts` + `src/tree/TreeItems.ts` | `RedisDatabaseTreeItem` → `scanAllKeys(options, '*')`(maxKeys=10000,**静默截断**)→ `RedisNamespaceFolderTreeItem` / `RedisKeyTreeItem`。`RedisKeysFolder` 为死代码(见 TASK-RD-06)。 |
| 菜单/命令 | `package.json`(同步 `package.base.json`、`package.mcp.json`) | `dbManager.openRedis` 挂在 `viewItem == connectionRedis || redisKey || redisKeys || redisDatabase || redisFolder`。 |
| i18n | `src/i18n/t.ts`(webview 字符串经 `getAllWebviewStrings()` 注入)、`package.nls*.json` | 新增 UI 文案都要在这里登记。 |

**测试基线**:`npm test`(vitest)。相关现有测试:`test/db/RedisClient.test.ts`、`test/webview/redisBrowserStore.test.ts`、`test/webview/redisKeyTree.test.ts`、`test/tree/TreeItems.test.ts`。仓库无 `@vue/test-utils`,`.vue` 模板不做挂载测试,逻辑一律下沉到 store / 纯函数层测试。

---

## 1. webview postMessage 协议清单

### 1.1 现有消息(main 上已实现)

**webview → extension**(`RedisBrowserPanel.ts` 的 `onDidReceiveMessage` 分发;所有消息均带 `panelId` + `connectionId`,大部分带 `database`):

| type | 关键字段 | 处理结果 |
|---|---|---|
| `redisGetDatabases` | — | 回 `redisDatabasesResult` |
| `redisScan` | `pattern`, `cursor`, `database` | 回 `redisScanResult` |
| `redisGet` | `key`, `database` | 回 `redisKeyDetail` |
| `redisSet` | `key`, `keyType('string'\|'hash')`, `value`, `database` | 写入后重新 `getKey`,回 `redisKeyDetail` |
| `redisSetTtl` | `key`, `seconds`, `database` | `EXPIRE` 后回 `redisKeyDetail` |
| `redisDelete` | `key`, `database` | 原生确认框 → `DEL`,**无回包** |
| `redisXadd` | `key`, `fields`, `entryId`, `trim`, `database` | `XADD` 后回 `redisKeyDetail` |
| `redisPubSubInit` | — | 建立订阅会话 |
| `redisPubSubSubscribe` / `redisPubSubUnsubscribe` | `channel` | — |
| `redisPubSubPsubscribe` / `redisPubSubPunsubscribe` | `pattern` | — |
| `redisPubSubPublish` | `channel`, `message` | 回 `redisPubSubPublishResult` |
| `redisGetSlowLogs` | `count`, `database` | 回 `redisSlowLogsResult` |
| `redisResetSlowLogs` | `database` | 重置后回 `redisSlowLogsResult` |
| `redisExecuteCli` | `command`, `database` | 回 `redisCliResult` |

**extension → webview**(均带 `panelId`):

| type | 关键字段 |
|---|---|
| `redisNavigate` | `database`, `key`(面板复用时由 `RedisBrowserPanel.open` 发出) |
| `redisDatabasesResult` | `databases: Array<{index, name, keysCount}>` |
| `redisScanResult` | `keys: string[]`, `cursor: string`, `database?` |
| `redisKeyDetail` | `key`, `keyType`, `value`, `ttl`, `truncated`, `display?`, `byteLength?` |
| `redisPubSubMessage` | `payload: {channel, pattern?, message, timestamp}` |
| `redisPubSubPublishResult` | `channel`, `receivers` |
| `redisSlowLogsResult` | `slowLogs`, `clientList` |
| `redisCliResult` | `command`, `result`, `durationMs`, `isError` |
| `redisError` | `message` |

### 1.2 本章新增 / 扩展的消息

| type | 方向 | 新增/扩展 | 字段 | 任务 |
|---|---|---|---|---|
| `redisGet` | w→e | 扩展 | + `cursor?: string`(集合分页游标)、+ `count?: number`(每页元素数,默认 200) | RD-02 |
| `redisKeyDetail` | e→w | 扩展 | + `nextCursor: string \| null`(null=无更多)、+ `elementCount?: number`(HLEN/LLEN/SCARD/ZCARD/XLEN 总数)、+ `appended: boolean`(true=追加页而非替换)、+ `memoryBytes?: number`(RD-08) | RD-02 / RD-08 |
| `redisSet` | w→e | 扩展 | + `delFields?: string[]`(hash 保存时需 HDEL 的字段) | RD-03 |
| `redisPersist` | w→e | 新增 | `key`, `database` → `PERSIST` 后回 `redisKeyDetail` | RD-03 |
| `redisKeyDeleted` | e→w | 新增 | `key`——删除确认通过并执行成功后回发;webview 收到后才从列表移除(取代现有乐观移除) | RD-03 |
| `redisMutate` | w→e | 新增 | `key`, `op`, 及各 op 的参数(见 RD-04),执行后回 `redisKeyDetail`(首页) | RD-04 |
| `redisCreateKey` | w→e | 新增 | `key`, `keyType`, `value`, `ttl?` → 创建成功回 `redisKeyDetail`;key 已存在回 `redisError` | RD-04 |
| `redisCliResult` | e→w | 扩展 | + `cancelled?: boolean`(危险命令确认被用户取消) | RD-05 |

> 约定:所有新增回包沿用现有 `panelId` 过滤惯例;webview 侧新增 `bridge.on(...)` 订阅时必须在 `onBeforeUnmount` 中释放,与现有 9 个 unsubscribe 保持一致。

---

## TASK-RD-01 恢复 Key 面板 UI(v0.1.1 模板回归)【Must】

### Goal

恢复 browser tab 左侧的 key 列表面板(树形 + 平铺)、过滤输入框、DB 切换下拉和「Load more」按钮。v0.1.0 有完整 `keys-panel`,v0.1.1(commit `d5cea43`)重写模板时整段删除,但**全部脚本逻辑与 CSS 均保留**——当前用户打开面板后看不到任何 key,只能靠树点进来,且 `onMounted` 里的 `scanKeys(true)` 白白执行了一次 SCAN 却不展示结果。

### Current(文件 + 函数)

- `webview/views/RedisBrowser.vue`
  - 模板 browser 分支(约 L821–886)只有 `<section class="detail-panel">`,没有 `redis-header`、`redis-split`、`keys-panel`。
  - **逻辑全部健在但悬空**:`patternInput` ref(L38)、`onPatternSubmit`(L380)、`onDatabaseChange`(L308)、`scanKeys`(L279)、`hasMoreKeys` computed(L153)、`selectKey`(L291)均未被模板引用;`RedisKeyTreeNodeItem` 在 L4 import 但未使用。
  - CSS 也健在未使用:`.redis-split`、`.keys-panel`、`.keys-list`、`.key-item`、`.keys-empty`、`.keys-footer`、`.db-switcher`、`.db-select`、`.view-mode-toggle`、`.view-mode-btn`、`.pattern-inline`。
  - `onMounted`(L726)无条件 `scanKeys(true)`,`redisScanResult` 由 `store.applyScanResult` 落进 `store.keys`,但无 UI 消费。
- `webview/stores/redisBrowser.ts`:`keys/cursor/pattern/loading`、`keyTree`(L99,`buildRedisKeyTree(keys)`)、`viewMode('tree'|'flat')`、`expandedFolders` + `toggleFolder/isFolderExpanded`、`databases/currentDb/setDatabase/setDatabases` 全部就绪。
- `webview/components/redis/RedisKeyTreeNodeItem.vue`:props `node/depth/selectedKey/expandedFolders`,emits `selectKey(key)/toggleFolder(id)`,组件本身完整可用。
- v0.1.0 模板参考:`git show 1a712f2:webview/views/RedisBrowser.vue`(L613–658 为 keys-panel 原始结构,当时是平铺列表,无树、无 DB 下拉)。

### Implementation

1. 在 browser 分支模板顶部恢复工具栏 `<header class="redis-header dbx-border">`,包含三块:
   - **DB 切换**:`<div class="db-switcher">` + `<select class="db-select" :value="store.currentDb" @change="onDatabaseChange">`,`<option v-for="db in store.databases" :value="String(db.index)">{{ db.name }} ({{ db.keysCount }})</option>`。`store.databases` 为空时(`redisDatabasesResult` 未回)渲染仅含当前 db 的兜底 option。
   - **过滤表单**:恢复 v0.1.0 的 `<form class="pattern-inline" @submit.prevent="onPatternSubmit">`,input `v-model="patternInput"`、placeholder `t('redisBrowser.searchPlaceholder')`、提交按钮 `t('redisBrowser.refresh')`。
   - **视图切换**:`<div class="view-mode-toggle">` 两个按钮(tree/flat),点击设置 `store.viewMode`,`:class="{ active: store.viewMode === 'tree' }"`。
2. 恢复 `<section class="redis-split">` 双栏布局,左栏 `<aside class="keys-panel dbx-border">`:
   - `<div class="keys-list">` 内按 `store.viewMode` 分支:
     - **tree 模式**:`<RedisKeyTreeNodeItem v-for="node in store.keyTree" :key="node.id" :node="node" :selected-key="store.selectedKey" :expanded-folders="store.expandedFolders" @select-key="selectKey" @toggle-folder="store.toggleFolder" />`
     - **flat 模式**:恢复 v0.1.0 的 `<button v-for="key in store.keys" class="key-item" :class="{ selected: store.selectedKey === key }" @click="selectKey(key)">{{ key }}</button>`
   - 空态:`store.keys.length === 0 && !store.loading` 时渲染 `<p class="keys-empty">{{ t('redisBrowser.noKeysFound') }}</p>`。
   - `<div class="keys-footer dbx-border">`:`v-if="hasMoreKeys"` 渲染按钮,`:disabled="store.loading"`,`@click="scanKeys(false)"`,文案 `store.loading ? t('Loading...') : t('redisBrowser.loadMore')`(两个 key 均已存在于 `src/i18n/t.ts`)。
3. 右栏保持现有 `<section class="detail-panel">` 原样,整体挪入 `redis-split` 内(v0.1.0 即此结构,CSS `.detail-panel` 无需改)。
4. 事件绑定核对清单(全部复用现有函数,不新写逻辑):`onPatternSubmit` → 提交过滤;`onDatabaseChange` → 换库并 `scanKeys(true)`;`selectKey(key)` → 发 `redisGet`;`store.toggleFolder(id)` → 展开折叠;`scanKeys(false)` → 追加下一页。
5. 确认「不再白拉 SCAN」:`onMounted` 的 `scanKeys(true)` 保留,其结果现在渲染进 keys-list;`redisNavigate` 分支(L666)换库后的 `scanKeys(true)` 同样有了展示出口,无需改动。

### Files

- `webview/views/RedisBrowser.vue`(仅模板区,脚本与 CSS 不动)

### Tests

- `test/webview/redisBrowserStore.test.ts`:补两条用例——(a) `applyScanResult` 追加第二页后 `keyTree` 包含两页的 key;(b) `setDatabase` 后 `keys/cursor/selectedKey/detail/expandedFolders` 全部复位(防止换库残留旧库 key)。
- 手动验收(F5 Extension Host):连接本地 Redis,`SEED` 若干 `user:1`、`user:2`、`order:1`;打开面板确认树中出现 `user (2)` 文件夹;切 flat 模式确认平铺;输入 `user:*` 过滤;切换 db;点 key 出 detail。

### Acceptance

- 打开 Redis 浏览器即可看到 key 列表(树形默认),无需借助侧边树。
- 过滤、换库、Load more、树/平铺切换、点选 key 全部可用;`cursor !== '0'` 时才显示 Load more。
- 初始 `scanKeys(true)` 的结果全部渲染,不存在「执行了 SCAN 但界面无变化」。
- `npm test` 全绿。

### Out of scope

- key 面板内的右键菜单、重命名、复制 key 名(后续任务)。
- 分页参数调整(`scanKeys` 仍用后端固定 COUNT 100)。
- 集合值的分页(TASK-RD-02)。

### Skip-if

- 模板中已存在 `class="keys-panel"` 且 `RedisKeyTreeNodeItem` 已在模板中被引用 —— 说明回归已被修复,跳过。

### Depends-on

- 无。

---

## TASK-RD-02 集合类型分页加载(getKey cursor/count)【Must】

### Goal

大集合 key 不再一次性全量拉取:`getKey` 支持 `cursor`/`count` 分页,底层改用 `HSCAN`/`SSCAN`/`LRANGE`/`ZRANGE`/`XRANGE` 逐页读取;回包携带 `nextCursor`/`elementCount`;UI 显示「已加载 X / 共 Y 个元素」+「加载更多」,截断文案区分「单值超 256KB 被截断」与「元素未加载完」两种语义,不再统一显示「Value truncated at 256KB threshold.」。

### Current(文件 + 函数)

- `src/db/RedisClient.ts` `readKeyValue`(L272–317)对集合类型全量读取:
  - hash → `HGETALL`(大 hash 阻塞 Redis 与插件双端);
  - list → `LRANGE key 0 -1`;set → `SMEMBERS`;zset → `ZRANGE 0 -1 WITHSCORES`(同样全量);
  - stream → `XRANGE - + COUNT 100`:**静默只取前 100 条,且 `truncated` 不反映条数截断**(`truncateStream` 只标记字段值超 256KB),用户完全无感知。
- `getKey`(L140)签名无分页参数;`RedisKeyDetail`(`src/db/redisTypes.ts` L30)无 `nextCursor/elementCount`。
- `src/webview/RedisBrowserPanel.ts` `redisGet` 分支(L154)不透传 cursor;`redisSet/redisXadd/redisSetTtl` 三处写后刷新也调用 `getKey`。
- `webview/views/RedisBrowser.vue`:`showTruncatedWarning`(L159)只看 `detail.truncated`,文案硬编码 `t('Value truncated at 256KB threshold.')`(L863);`selectKey`(L291)不带 cursor。
- `webview/stores/redisBrowser.ts` `applyKeyDetail`(L210)整体替换 `detail`,无追加合并能力。

### Implementation

1. **类型**(`src/db/redisTypes.ts`):`RedisKeyDetail` 增加 `nextCursor?: string | null` 与 `elementCount?: number`;新增 `export interface RedisKeyPageRequest { cursor?: string; count?: number }`。
2. **后端**(`src/db/RedisClient.ts`):
   - 新增常量 `export const REDIS_COLLECTION_PAGE_SIZE = 200`。
   - `getKey(options, key, page?: RedisKeyPageRequest)`:把 `page` 透传给 `readKeyValue`;string 类型忽略分页(维持 256KB 截断语义)。
   - `readKeyValue` 各分支改造(`count = page?.count ?? REDIS_COLLECTION_PAGE_SIZE`):
     - **hash**:`HSCAN key <cursor> COUNT <count>` 循环直到累计字段数 ≥ count 或游标归 0(HSCAN 的 COUNT 只是 hint);`elementCount = await client.hlen(key)`;`nextCursor` = 归 0 则 `null` 否则返回游标。
     - **set**:同上用 `SSCAN` + `SCARD`。
     - **list**:cursor 语义为起始下标(首页 `'0'`);`LRANGE key start start+count-1`;`elementCount = LLEN`;`nextCursor = start + 返回条数 < llen ? String(start + 返回条数) : null`。
     - **zset**:cursor 为 offset;`ZRANGE key offset offset+count-1 WITHSCORES`(保持分数序,故不用 ZSCAN);`elementCount = ZCARD`;nextCursor 同 list。
     - **stream**:首页 `XRANGE key - + COUNT count`;后续页 cursor 为上一页最后 entry id,请求 `XRANGE key (<lastId> + COUNT count`(排他区间,Redis ≥ 6.2);`elementCount = XLEN`;返回满 count 条时 `nextCursor = 最后一条 id`,否则 `null`。
     - 各分支现有 `truncate*` 逻辑保留(负责单值 256KB 截断),与分页正交。
   - `scanAllKeys` / `scanKeys` 不动。
3. **面板**(`src/webview/RedisBrowserPanel.ts`):
   - `RedisMessage` 接口已有 `cursor/count` 字段声明,`redisGet` 分支读取 `message.cursor`/`message.count` 传给 `getKey`;回包统一补 `nextCursor: detail.nextCursor ?? null`、`elementCount: detail.elementCount`、`appended: message.cursor !== undefined && message.cursor !== null`。
   - 抽一个私有辅助 `postKeyDetail(panel, panelId, detail, appended)` 收敛 `redisSet/redisXadd/redisSetTtl/redisGet` 四处重复的回包代码(均为 `appended: false` 首页刷新)。
4. **store**(`webview/stores/redisBrowser.ts`):
   - `RedisKeyDetailState`/`RedisKeyDetailMessage` 增加 `nextCursor: string | null`、`elementCount?: number`。
   - `applyKeyDetail(payload)`:`payload.appended === true` 且 `detail.value` 已存在同 key 时**合并**——hash 合并 Record、list/set/zset/stream 数组 concat,更新 `nextCursor/elementCount`;否则整体替换(现行为)。追加分支写成独立纯函数 `mergeKeyDetailPage(prev, page)` 导出,便于单测。
5. **UI**(`webview/views/RedisBrowser.vue`):
   - 新增 `loadMoreElements()`:`postMessage({ type: 'redisGet', ..., key: store.detail.key, cursor: store.detail.nextCursor, count: 200 })`。
   - detail-panel 中集合类型 grid 下方渲染状态条:`已加载 {当前条数} / {elementCount} 个元素`,`nextCursor !== null` 时显示「加载更多」按钮。
   - 截断文案拆分为两条独立提示:
     - `detail.truncated` → `t('redisBrowser.valueTruncated')`(沿用现有 256KB 文案,仅在确为单值截断时显示);
     - `nextCursor !== null` → 新 i18n key `redisBrowser.moreElements`,如 `“已加载 {loaded} / {total} 个元素,点击加载更多”`——**不得**把元素未加载完显示成「256KB 截断」。
   - hash 编辑注意:追加页后 `watch(store.detail)` 会重建 `editHashFields`,保持现有行为即可(编辑中途点加载更多会刷新编辑区,可接受;在提示条注明)。
6. **i18n**(`src/i18n/t.ts`):新增 `redisBrowser.moreElements`、`redisBrowser.loadedElements`、`redisBrowser.loadMoreElements` 等 key。

### Files

- `src/db/redisTypes.ts`、`src/db/RedisClient.ts`、`src/webview/RedisBrowserPanel.ts`
- `webview/stores/redisBrowser.ts`、`webview/views/RedisBrowser.vue`
- `src/i18n/t.ts`

### Tests

- `test/db/RedisClient.test.ts`(mock ioredis,沿用现有 stub 风格):
  - hash:HSCAN 两页游标衔接、`elementCount=HLEN`、末页 `nextCursor=null`;
  - list/zset:offset 游标计算(恰好整除与非整除两种边界);
  - stream:首页 `-`、次页 `(lastId` 排他起点、满页/不满页的 nextCursor;
  - string:分页参数被忽略,`truncated` 语义不变。
- `test/webview/redisBrowserStore.test.ts`:`mergeKeyDetailPage` 对 hash 合并、list concat、`appended:false` 时整体替换;`nextCursor/elementCount` 落进 state。

### Acceptance

- 10 万成员的 zset:打开 key 秒级返回前 200 条,底部显示「已加载 200 / 100000」,连点加载更多可继续翻页,顺序按 score。
- stream 超过一页时明确提示未加载完,而不是静默只显示 100 条。
- 单个 string 值 >256KB 时仍显示 256KB 截断提示;两种提示不混用。
- 写入后刷新(`redisSet` 等)回到首页,`appended:false`。

### Out of scope

- 元素级搜索/过滤(HSCAN MATCH)。
- 虚拟滚动 / 无限滚动(点击式加载即可)。
- string 类型的按字节续传。

### Skip-if

- `RedisClient.getKey` 已接受第三个分页参数且 `redisKeyDetail` 回包含 `nextCursor` —— 已实现,跳过。

### Depends-on

- 无硬依赖(可与 RD-01 并行;验收时借助 RD-01 的面板或 `initialKey` 直达)。

---

## TASK-RD-03 写入正确性:hash diff+HDEL、SET KEEPTTL、TTL=0 确认、PERSIST【Must】

### Goal

修复三个数据正确性缺陷并补一个缺失能力:(1) hash 保存时被用户删除的字段要真正 `HDEL`,而不是只 `HSET` 残留;(2) string 保存不再抹掉 TTL(`SET ... KEEPTTL`);(3) `TTL=0` 等价于立即删 key,必须弹确认;(4) 提供 `PERSIST` 移除过期时间。

### Current(文件 + 函数)

- `src/db/RedisClient.ts` `setKey`(L156–183):
  - string 分支 `client.set(key, value)` —— **SET 默认清除 TTL**,用户编辑一个带过期的缓存值后过期时间凭空消失;
  - hash 分支 `client.hset(key, value)` —— 只增改不删;且 `entries.length === 0` 时直接 return(全删字段的保存变成 no-op);
  - `setTtl`(L185)`client.expire(key, seconds)`,`seconds=0` 会立即删除 key。
- `src/webview/RedisBrowserPanel.ts`:
  - `redisSet` 分支(L175)`parseSetValue` 只组装 Record,无删除字段概念;
  - `redisSetTtl` 分支(L301)校验 `seconds < 0` 拒绝,但 **0 直接放行**,无确认;
  - `redisDelete` 分支(L334)已有 `showWarningMessage({ modal: true })` 确认样板,可直接仿照。
- `webview/views/RedisBrowser.vue`:
  - `saveValue`(L315)把 `editHashFields` 全量转成 Record 发送,不知道哪些字段被 `removeHashField`(L390)删掉了;
  - `applyTtl`(L341)`seconds < 0` 拒绝、0 放行;UI 无 PERSIST 入口,`ttlDisplay`(L265)只展示。
- `webview/stores/redisBrowser.ts` `applyKeyDetail`:`detail.value` 即加载快照,可作为 diff 基准。

### Implementation

1. **hash diff 保存**:
   - `webview/views/RedisBrowser.vue` `saveValue()` hash 分支:以 `store.detail.value`(加载快照)的字段集为基准,`delFields = 快照字段 − 当前 editHashFields 字段`;payload 变为 `{ type: 'redisSet', ..., value: <当前字段 Record>, delFields }`。快照为空对象时 `delFields=[]`。
   - `src/webview/RedisBrowserPanel.ts` `redisSet` 分支:解析 `message.delFields`(校验为 `string[]`),传给 `setKey`。
   - `src/db/RedisClient.ts` `setKey` hash 分支签名扩展为 `setKey(options, key, value, type, delFields?: string[])`:
     - `entries.length === 0 && delFields.length === 0` → return(维持 no-op);
     - 否则 `client.multi()`,有 entries 则 `.hset(key, value)`,有 delFields 则 `.hdel(key, ...delFields)`,`.exec()`。用自包含的 `multi().exec()`,不留事务状态,池连接安全。
2. **string KEEPTTL**:`setKey` string 分支改为 `client.set(key, value, 'KEEPTTL')`;catch `ERR syntax error`(Redis < 6.0)时回退为 `TTL 读取 → SET → TTL>0 则 EXPIRE 复原` 的三步兜底。
3. **TTL=0 确认 + `redisKeyDeleted` 回包**:
   - `RedisBrowserPanel.ts` `redisSetTtl` 分支,`seconds === 0` 时插入模态确认(仿 `redisDelete` 样板):文案 `t('Setting TTL to 0 deletes key "{key}" immediately. Continue?')`,确认按钮 `t('Delete')`;取消则直接 return(不回包)。确认后执行 `expire`,**跳过**现有的「重新 `getKey` 回 `redisKeyDetail`」步骤(key 已删,`getKey` 必抛 `Key not found` 误报),改回 `postMessage({ type: 'redisKeyDeleted', panelId, key })`。
   - 顺带修复既有缺陷:`webview/views/RedisBrowser.vue` `deleteCurrentKey()`(L364)当前在发送 `redisDelete` 后**立即**乐观 `store.removeKey`,而确认框在 extension 侧——用户点取消后 UI 中 key 已消失。改为:`deleteCurrentKey` 只发消息;`RedisBrowserPanel.ts` `redisDelete` 分支在确认并 `deleteKey` 成功后回 `redisKeyDeleted`;webview 新增 `bridge.on('redisKeyDeleted', ...)` 订阅,收到后才 `store.removeKey(key)`(记得在 `onBeforeUnmount` 释放)。TTL=0 路径复用同一订阅。
4. **PERSIST**:
   - `src/db/RedisClient.ts` 新增 `async persist(options, key): Promise<void>` → `client.persist(key)`;
   - `RedisBrowserPanel.ts` 新增 `redisPersist` 分支:`persist` 后重新 `getKey` 回 `redisKeyDetail`(复用 RD-02 的 `postKeyDetail`);
   - `webview/views/RedisBrowser.vue`:`ttlDisplay` 旁在 `detail.ttl > 0` 时渲染「移除过期(PERSIST)」小按钮,`postMessage({ type: 'redisPersist', ... })`。
5. **i18n**:`src/i18n/t.ts` 新增 TTL=0 确认文案与 PERSIST 按钮文案。

### Files

- `src/db/RedisClient.ts`、`src/webview/RedisBrowserPanel.ts`
- `webview/views/RedisBrowser.vue`
- `src/i18n/t.ts`

### Tests

- `test/db/RedisClient.test.ts`:
  - `setKey('hash', value, delFields)` 断言 multi 队列同时含 HSET 与 HDEL;仅删不改(entries 空 + delFields 非空)也执行 HDEL;
  - `setKey('string')` 断言 `set(key, value, 'KEEPTTL')`;模拟 syntax error 时断言 TTL 兜底路径;
  - `persist` 调用 `client.persist`。
- `test/webview/redisBrowserStore.test.ts`:构造快照 `{a,b,c}` → 编辑为 `{a,c'}`,断言 diff 函数产出 `delFields=['b']`、value 含更新后的 `c`(把 diff 逻辑抽成 store 或 utils 纯函数 `diffHashFields(original, edited)` 以便直测)。

### Acceptance

- 带 TTL 的 string 保存后 `TTL key` 不变(手测:`SET k v EX 100` → 面板改值 → `TTL k` 仍约 100)。
- hash 删除一行字段并保存后,`HGETALL` 不再包含该字段;删光所有字段保存,key 变空(Redis 自动删除空 hash,面板下次加载报 Key not found 属预期,列表移除)。
- 面板输入 TTL=0 提交会弹出模态确认;取消则无副作用,**key 仍留在左侧列表**(删除确认取消同理——回归验证 `redisKeyDeleted` 链路)。
- PERSIST 按钮把 `ttl` 变为 -1,`ttlDisplay` 显示「No expiry」。

### Out of scope

- hash 字段级重命名(HDEL+HSET 组合由用户通过删行+加行表达)。
- `EXPIREAT` / 毫秒级 `PEXPIRE`。
- string 编辑的乐观锁 / WATCH 并发保护。

### Skip-if

- `setKey` 已含 `KEEPTTL` 且面板已有 `redisPersist` 分支 —— 跳过。

### Depends-on

- 无(与 RD-02 都会改 `redisSet` 回包处刷新逻辑,后实施的一方注意合并 `postKeyDetail` 辅助)。

---

## TASK-RD-04 list/set/zset/stream 写入 + 新建 Key【Must】

### Goal

补齐四种集合类型的元素级写入(当前只读),并提供两条「新建 Key」入口:面板内按钮 + 侧边树右键 Add Key。

### Current(文件 + 函数)

- `src/db/RedisClient.ts`:写命令仅 `setKey`(string/hash)、`xadd`、`deleteKey`、`setTtl`;无 list/set/zset 任何写入,无按 id 删 stream 条目,无「创建新 key」。
- `src/webview/RedisBrowserPanel.ts`:`parseKeyType`(L415)只认 `'string' | 'hash'`,其余类型的 `redisSet` 直接 `postError('Invalid key type for redisSet')`。
- `webview/views/RedisBrowser.vue`:`canEdit`(L154)限定 string/hash;list/set/zset 在 `DbxDataGrid` 只读展示;stream 仅有 XADD modal(L1184)。
- 树侧:`package.json`(及 `package.base.json`、`package.mcp.json`)`view/item/context` 对 redis 项只有 `dbManager.openRedis`;`src/extension.ts` L420 起的 `openRedis` 命令是新命令注册的参考样板;缓存失效可用 `ConnectionService.invalidateConnection(connectionId)`(`src/db/schemaCache.ts` 仅支持按连接前缀失效)。

### Implementation

1. **后端命令封装**(`src/db/RedisClient.ts`)新增:

   | 方法 | Redis 命令 | 说明 |
   |---|---|---|
   | `listPush(options, key, values, head)` | `LPUSH` / `RPUSH` | head=true 头插 |
   | `listSet(options, key, index, value)` | `LSET` | 按下标改 |
   | `listRemoveAt(options, key, index)` | `multi(): LSET index <uuid哨兵> → LREM 1 <哨兵>` | Redis 无按下标删,用哨兵法,`randomUUID()` 做哨兵值 |
   | `setAdd(options, key, members)` / `setRemove(options, key, members)` | `SADD` / `SREM` | |
   | `zsetAdd(options, key, entries: Array<{member, score}>)` | `ZADD`(默认 upsert) | 也用于改分数 |
   | `zsetRemove(options, key, members)` | `ZREM` | |
   | `streamDelete(options, key, entryIds)` | `XDEL` | |
   | `createKey(options, key, keyType, initial, ttlSeconds?)` | 见下 | 新建 |

   `createKey` 逻辑:`EXISTS key` 为 1 → throw `Key already exists: <key>`(string 类型可直接 `SET key v NX` 原子化;其余类型 EXISTS+写入非原子,本地工具可接受,代码注释注明);按类型分发 `SET` / `HSET` / `RPUSH` / `SADD` / `ZADD` / `XADD *`;`ttlSeconds > 0` 时追加 `EXPIRE`。
2. **消息协议**(`src/webview/RedisBrowserPanel.ts`)新增两个分支:
   - `redisMutate`:字段 `key` + `op` + 按 op 的参数,映射到上表方法:

     ```
     op: 'lpush' | 'rpush'   → values: string[]
     op: 'lset'              → index: number, value: string
     op: 'lremIndex'         → index: number
     op: 'sadd' | 'srem'     → members: string[]
     op: 'zadd'              → entries: Array<{member: string, score: number}>
     op: 'zrem'              → members: string[]
     op: 'xdel'              → entryIds: string[]
     op: 'hset'              → fields: Record<string, string>
     op: 'hdel'              → fields: string[]
     ```

     未知 op → `postError`。执行成功后 `getKey` 首页并回 `redisKeyDetail`(复用 RD-02 `postKeyDetail`)。`xdel`/`srem`/`zrem`/`lremIndex` 属删除类,在面板侧加模态确认(仿 `redisDelete`)。
   - `redisCreateKey`:字段 `key/keyType/value/ttl`;`value` 按类型解析(string→string;hash/stream→Record;list/set→string[];zset→entries)。成功回 `redisKeyDetail`(webview 端收到后若 `store.keys` 不含该 key 则 unshift 插入并选中);key 已存在 → `postError`。
3. **UI**(`webview/views/RedisBrowser.vue`):
   - detail-toolbar 按类型追加操作按钮:list「添加元素(可选头/尾)」、set「添加成员」、zset「添加/更新成员」、stream 复用 XADD;均弹轻量 modal(复用 XADD modal 的结构与样式类)。
   - 集合 grid 增加行操作:选中行后「删除所选」按钮(list→`lremIndex`,set→`srem`,zset→`zrem`,stream→`xdel`);list 行「编辑」→ modal 内改值发 `lset`。**不改造 `DbxDataGrid` 的行内编辑**(其 editable 通道目前仅服务 hash),用 modal 保持改动面小。
   - keys-panel 头部(RD-01 恢复的结构)加「+ 新建 Key」按钮 → 新建 modal:key 名、类型下拉(六类)、按类型渲染初始值表单、可选 TTL;提交发 `redisCreateKey`。
4. **树右键 Add Key**:
   - `package.json` + `package.base.json` + `package.mcp.json`:`contributes.commands` 增加 `dbManager.addRedisKey`(title `%atDatabase.command.addRedisKey.title%`,四份 `package.nls*.json` 补词条);`view/item/context` 增加 `when: view == dbManager.connections && (viewItem == connectionRedis || viewItem == redisDatabase || viewItem == redisFolder)`,group `management`。
   - `src/extension.ts` 注册命令(仿 `openRedis` 的 item 类型分发):解析 `connectionId/databaseIndex`;`RedisNamespaceFolderTreeItem` 时 key 名 InputBox 预填 `${item.fullPath}:`;流程 = QuickPick 选类型 → InputBox 输 key 名 → InputBox 输初始值(string 直接输;集合类型只收首个元素/字段,复杂初始化引导去面板做)→ `connectionService.withRedis(connectionId, (o) => redisClient.createKey(o, ...), { database })` → `connectionService.invalidateConnection(connectionId)` + `treeProvider.refresh()` → `RedisBrowserPanel.open(..., initialKey=新key, initialDatabase)` 直达详情。

### Files

- `src/db/RedisClient.ts`、`src/webview/RedisBrowserPanel.ts`、`src/extension.ts`
- `webview/views/RedisBrowser.vue`(必要时抽 `webview/components/redis/RedisAddKeyModal.vue`)
- `package.json`、`package.base.json`、`package.mcp.json`、`package.nls.json`、`package.nls.zh.json`、`package.nls.zh-cn.json`、`package.nls.zh-hans.json`
- `src/i18n/t.ts`

### Tests

- `test/db/RedisClient.test.ts`:每个新方法断言底层命令与参数(`lpush/rpush/lset/multi哨兵删除/sadd/srem/zadd/zrem/xdel`);`createKey` 对已存在 key 抛错、string 走 `SET NX`、ttl 生效。
- `test/webview/redisBrowserStore.test.ts`:`redisKeyDetail` 携带新 key 时 unshift 进 `keys` 并选中(若该逻辑落在 store action)。
- 手动:六种类型各建一个 key,树与面板双入口;list 头插/尾插顺序正确;zset 改分数后排序变化;stream XDEL 后条目消失。

### Acceptance

- list/set/zset/stream 均可在面板内添加、删除元素(删除有确认),操作后视图自动刷新为首页。
- 面板与树右键均可新建六种类型 key;重名被拒绝并提示;树在创建后刷新可见新 key。
- `redisSet` 原 string/hash 路径行为不变。

### Out of scope

- stream 消费组管理(XGROUP/XACK)。
- 批量导入元素、TTL 之外的 key 级选项(NX/XX 细分)。
- `DbxDataGrid` 行内编辑通道扩展到 list/zset。

### Skip-if

- `RedisBrowserPanel.ts` 已存在 `redisMutate` 或 `redisCreateKey` 分支 —— 对应部分跳过。

### Depends-on

- TASK-RD-02(复用 `postKeyDetail` 与 getKey 首页刷新语义;若 RD-02 未实施,则退化为调用现签名 `getKey(options, key)`,不阻塞)。
- UI 入口依赖 TASK-RD-01(「+ 新建 Key」按钮挂在 keys-panel 上)。

---

## TASK-RD-05 CLI:危险命令二次确认 + 池连接污染防护【Must】

### Goal

CLI tab 当前**任何命令都直接在池化连接上执行**:`FLUSHALL` 一键清库无确认;`SELECT`/`SUBSCRIBE`/`MULTI` 会永久污染共享连接(改库、进订阅态、留事务态),导致同连接的后续所有面板/树操作错乱。目标:危险命令弹模态确认后可执行(**不是一律拒绝**);状态污染类与阻塞类命令明确拒绝并给出替代入口提示。

### Current(文件 + 函数)

- `src/db/RedisClient.ts` `executeRawCommand`(L403–422):`parseCommandTokens` 后直接 `session.client.call(command, ...args)`,**无任何分类/拦截**;错误仅格式化为 `(error) ...` 字符串。
- `connect()`(L424):`options.pooledDatabase === dbIndex` 时复用 `options.redis` 池连接 —— 即 CLI 命令默认跑在共享连接上;`SELECT n` 执行后池连接实际 db 与 `pooledDatabase` 记录不一致,后续 `withRedis` 全部读写错库。
- `src/webview/RedisBrowserPanel.ts` `redisExecuteCli`(L383):直接透传。
- 参考样板:`src/safety/destructiveSql.ts` 的 `{ dangerous, reason }` 纯函数 + `QueryPanel.ts` L203 的确认流程,本任务按同一模式做 Redis 版。

### Implementation

1. **新建纯函数分类器** `src/db/redisCliGuard.ts`:

   ```ts
   export type CliCommandVerdict =
     | { kind: 'safe' }
     | { kind: 'confirm'; reason: string }   // 弹确认后可执行
     | { kind: 'reject'; reason: string };   // 直接拒绝,给替代入口

   export function classifyCliCommand(tokens: string[]): CliCommandVerdict
   ```

   分类表(命令名大小写不敏感,取 `tokens[0]`,子命令看 `tokens[1]`):
   - **reject(状态污染)**:`SELECT`(提示改用面板 DB 下拉)、`SUBSCRIBE`/`PSUBSCRIBE`/`UNSUBSCRIBE`/`PUNSUBSCRIBE`/`SSUBSCRIBE`/`SUNSUBSCRIBE`(提示用 Pub/Sub tab)、`MULTI`/`EXEC`/`DISCARD`/`WATCH`/`UNWATCH`(事务态)、`MONITOR`、`CLIENT REPLY`/`CLIENT NO-EVICT`(连接态)。
   - **reject(阻塞池连接)**:`BLPOP`/`BRPOP`/`BLMOVE`/`BRPOPLPUSH`/`BLMPOP`/`BZPOPMIN`/`BZPOPMAX`/`BZMPOP`/`WAIT`,以及含 `BLOCK` 参数的 `XREAD`/`XREADGROUP`。
   - **confirm(危险但允许)**:`FLUSHALL`、`FLUSHDB`、`CONFIG SET`/`CONFIG REWRITE`/`CONFIG RESETSTAT`、`SHUTDOWN`、`DEBUG`、`SWAPDB`、`REPLICAOF`/`SLAVEOF`、`FAILOVER`、`CLUSTER`(除 `INFO`/`NODES`/`SLOTS`/`SHARDS` 只读子命令)、`SCRIPT FLUSH`、`CLIENT KILL`、`RESTORE`、`MIGRATE`、`KEYS`(性能风险,reason 单独说明)。
   - 其余 → safe。
   - 设计说明写入文件头注释:污染类选择「拒绝 + 指路」而非独立连接,因为 SELECT/SUBSCRIBE 在本插件里均有等价 UI,养成独立连接反而鼓励绕过 UI;将来若需支持,再给 `executeRawCommand` 加 `dedicated: true` 选项走 `owned` 连接(`connect()` 已天然支持,传入不带 `redis` 池字段的 options 即可)。
2. **面板接线**(`src/webview/RedisBrowserPanel.ts` `redisExecuteCli` 分支):
   - `parseCommandTokens(rawCommand)`(从 `RedisClient.ts` 导出,已是导出函数)→ `classifyCliCommand(tokens)`;
   - `reject` → 直接回 `redisCliResult`,`result = '(blocked) <reason>'`、`isError: true`,不触达 Redis;
   - `confirm` → `vscode.window.showWarningMessage(t('Run "{cmd}" on {label}? {reason}'), { modal: true }, t('Run'))`;取消 → 回 `redisCliResult`,`result = '(cancelled)'`、`isError: false`、`cancelled: true`(webview 侧灰色渲染);确认 → 照常执行;
   - `safe` → 现流程不变。
3. **webview**(`webview/views/RedisBrowser.vue` + `webview/stores/redisBrowser.ts`):`RedisCliEntry` 增加 `cancelled?: boolean`;`redisCliResult` 监听处透传;`cli-result-block` 对 `cancelled` 加弱化样式(复用 `.text-muted`)。
4. **i18n**:确认文案、blocked/cancelled 提示语进 `src/i18n/t.ts`。

### Files

- `src/db/redisCliGuard.ts`(新建)
- `src/webview/RedisBrowserPanel.ts`
- `webview/stores/redisBrowser.ts`、`webview/views/RedisBrowser.vue`
- `src/i18n/t.ts`

### Tests

- 新建 `test/db/redisCliGuard.test.ts`:逐类断言 —— `select 1`→reject;`SUBSCRIBE ch`→reject;`multi`→reject;`XREAD BLOCK 0 STREAMS s $`→reject 而 `XREAD COUNT 10 STREAMS s 0`→safe;`FLUSHALL`/`flushdb async`→confirm;`CONFIG GET maxmemory`→safe 而 `CONFIG SET maxmemory 0`→confirm;`CLUSTER INFO`→safe 而 `CLUSTER RESET`→confirm;`GET k`/`SCAN 0`→safe;大小写混排。
- `test/webview/redisBrowserStore.test.ts`:`cancelled` 条目落入 `cliOutputs` 且不进 `cliHistory` 重复项逻辑照旧。

### Acceptance

- CLI 输入 `FLUSHALL` 弹模态确认,取消后 Redis 数据无变化且输出区显示 `(cancelled)`。
- 输入 `SELECT 3` 被拒绝,输出提示改用 DB 下拉;执行后面板/树的后续操作全部正常(池连接未被改库)。
- `SUBSCRIBE x`、`MULTI` 均被拒绝且池连接不进入异常状态(可用后续 `PING` 验证)。
- 普通命令(`GET`/`SET`/`INFO` 等)行为与耗时显示与现状一致。

### Out of scope

- CLI 多行脚本 / EVAL 沙箱分析(EVAL 按 safe 放行)。
- 独立连接执行通道(仅在注释中预留设计)。
- 命令自动补全。

### Skip-if

- `src/db/redisCliGuard.ts`(或等价分类器)已存在并接入 `redisExecuteCli` —— 跳过。

### Depends-on

- 无。

---

## TASK-RD-06 侧边树 10000 key 截断提示 + 清理 RedisKeysFolder【Must】

### Goal

侧边树对超过 10000 key 的库**静默截断**,用户以为看到了全部;补上明确的截断提示节点。同时清理 `RedisKeysFolder` 死代码。

### Current(文件 + 函数)

- `src/db/RedisClient.ts` `scanAllKeys(options, pattern='*', maxKeys=10000)`(L103):`allKeys.length >= maxKeys` 时 break,返回 `string[]`,**丢失了「是否截断」信息**(且实际返回可能略超 10000,因为整批 push 后才判断)。
- `src/tree/ConnectionsTreeProvider.ts`:`RedisDatabaseTreeItem` 子节点(L126–151)与 `RedisNamespaceFolderTreeItem` 子节点(L153–178)两处调用 `scanAllKeys`,结果经 `getCachedSchema` 缓存(key `${connectionId}:redis:${db}:keys`)后 `buildRedisKeyTree`,无任何截断展示。
- `src/tree/TreeItems.ts` `RedisKeysFolder`(L107–130):除 `src/extension.ts` L427/L445 的 `instanceof` 分支和 `test/tree/TreeItems.test.ts` L106 外**无任何构造点**——树上永远不会出现该节点,`package.json` 菜单 when 里的 `viewItem == redisKeys` 也永远不命中。
- `RedisDatabaseTreeItem` 的 `keysCount` 来自 `INFO keyspace`(真实总数),可与 10000 上限对比。

### Implementation

1. **让截断可见**(推荐做法:改返回类型):
   - `scanAllKeys` 返回 `Promise<{ keys: string[]; truncated: boolean }>`;循环内累计到 `maxKeys` 时 `keys.length = maxKeys`(裁齐)并 `truncated = true`。
   - `ConnectionsTreeProvider.ts` 两处调用点解构 `{ keys, truncated }`(缓存值类型同步变化,缓存 key 不变);
   - `RedisDatabaseTreeItem` 子节点分支:`truncated === true` 时在返回数组**末尾**追加一个提示项 —— 新建 `RedisTruncatedNoticeTreeItem extends vscode.TreeItem`(`src/tree/TreeItems.ts`):label `t('Showing first {n} keys — open browser to search all', { n: 10000 })`,`ThemeIcon('info')`,`collapsibleState: None`,`command = dbManager.openRedis`(参数为所在 db 的 `RedisDatabaseTreeItem` 等价物),`contextValue = 'redisTruncatedNotice'`;
   - `RedisNamespaceFolderTreeItem` 分支同样在 `truncated` 时追加(命名空间数量可能因截断失真,提示同样必要)。
2. **清理 `RedisKeysFolder`**(选「删除」而非「启用」:树已有 db→namespace→key 三级结构,再引入 "Keys (*)" 分组层与现有层级冗余):
   - 删除 `src/tree/TreeItems.ts` 中类定义;
   - 删除 `src/extension.ts` 的 import 与 `instanceof RedisKeysFolder` 分支(L16、L427、L445–448);
   - 删除 `test/tree/TreeItems.test.ts` 对应用例(L106–110)与 import;
   - `package.json` / `package.base.json` / `package.mcp.json` 的 `dbManager.openRedis` 菜单 when 中移除 `viewItem == redisKeys`。
   - 注:`t('Keys ({pattern})')` 使用的是原文兜底(`src/i18n/t.ts` 中无此词条),无需清理词条表。
3. **i18n**:截断提示词条进 `src/i18n/t.ts` 与 `package.nls*.json`(如涉及)。

### Files

- `src/db/RedisClient.ts`、`src/tree/ConnectionsTreeProvider.ts`、`src/tree/TreeItems.ts`、`src/extension.ts`
- `package.json`、`package.base.json`、`package.mcp.json`
- `test/tree/TreeItems.test.ts`、`src/i18n/t.ts`

### Tests

- `test/db/RedisClient.test.ts`:mock SCAN 游标多轮返回,断言 `maxKeys` 截断时 `truncated: true` 且 `keys.length === maxKeys`;单轮扫完 `truncated: false`。
- `test/tree/TreeItems.test.ts`:新增 `RedisTruncatedNoticeTreeItem` 构造断言(label / contextValue / 不可折叠);删除 `RedisKeysFolder` 用例。
- 全仓 `rg RedisKeysFolder` 无残留引用,`npm test` 全绿。

### Acceptance

- 库 key 数 > 10000 时,树的 db 节点展开后末尾出现信息节点,点击直达 Redis 浏览器;≤ 10000 时无该节点。
- `RedisKeysFolder` 全链路删除,编译与测试通过。

### Out of scope

- maxKeys 做成用户可配置项。
- 树的按需分层 SCAN(每层 `MATCH prefix:*`)——属性能优化章节。

### Skip-if

- `scanAllKeys` 已返回带 `truncated` 的结构体 —— 第 1 步跳过;`RedisKeysFolder` 已不存在 —— 第 2 步跳过。

### Depends-on

- 无。

---

## TASK-RD-07 string 值 JSON 格式化视图【Should】

### Goal

string 类型值为合法 JSON 时,提供「Raw / JSON」切换,JSON 模式下 2 空格缩进美化只读展示,提升排查缓存对象的效率。纯 webview 改动,无新消息。

### Current(文件 + 函数)

- `webview/views/RedisBrowser.vue`:string 非二进制值直接渲染 `<textarea class="value-textarea" v-model="editStringValue">`(L875–879),无任何格式化;二进制走 hex dump grid(`isBinaryString`/`binaryHexRows`,L160–168)。
- 编辑保存链路 `saveValue()` 依赖 `editStringValue` 原文,格式化视图不得污染保存内容。

### Implementation

1. `RedisBrowser.vue` 新增:
   - `const stringViewMode = ref<'raw' | 'json'>('raw')`;`watch(store.detail)` 时重置为 `'raw'`。
   - `const parsedJson = computed(() => ...)`:仅当 `detail.keyType === 'string' && display !== 'base64' && !detail.truncated` 时尝试 `JSON.parse(editStringValue)`,成功返回 `JSON.stringify(parsed, null, 2)`,失败返回 `null`。**截断值不提供 JSON 视图**(半截 JSON 必解析失败,顺带避免误导)。
   - `canShowJson = computed(() => parsedJson.value !== null)`。
2. detail-toolbar 在 string 类型时渲染切换按钮组(复用 `.view-mode-toggle`/`.view-mode-btn` 样式类):Raw / JSON,JSON 按钮 `:disabled="!canShowJson"` 并加 title 提示「值不是合法 JSON」。
3. JSON 模式渲染 `<pre class="value-json">{{ parsedJson }}</pre>`(只读;样式仿 `.cli-result-block`:等宽、pre-wrap、可滚动);「保存」按钮在 JSON 模式下隐藏或禁用,提示切回 Raw 编辑。
4. 把「字符串是否可 JSON 化」抽成纯函数 `tryFormatJson(raw: string): string | null` 放 `webview/utils/redisJson.ts`,便于单测(空串、非 JSON、嵌套对象、数字字面量 —— 注意 `JSON.parse('42')` 合法,产品决策:标量 JSON 也允许切换,行为一致性优先)。
5. i18n:Raw/JSON 标签与禁用提示进 `src/i18n/t.ts`。

### Files

- `webview/views/RedisBrowser.vue`、`webview/utils/redisJson.ts`(新建)
- `src/i18n/t.ts`

### Tests

- 新建 `test/webview/redisJson.test.ts`:合法对象/数组/标量 → 格式化输出;非法 JSON/空串 → null;含 Unicode 与转义字符往返不丢失。

### Acceptance

- 值为 `{"a":1}` 的 key:JSON 按钮可用,切换后看到缩进美化;编辑在 Raw 模式进行且保存内容为原文。
- 值为 `hello`:JSON 按钮禁用。
- 截断的大 JSON 不提供 JSON 视图。

### Out of scope

- JSON 编辑模式、语法高亮(CodeMirror 集成)、JSONPath 查询。
- hash 字段值的 JSON 预览。

### Skip-if

- `RedisBrowser.vue` 已有 JSON 视图切换 —— 跳过。

### Depends-on

- 无(建议在 RD-02 之后做,减少对 `RedisBrowser.vue` 的合并冲突)。

---

## TASK-RD-08 key 详情显示 MEMORY USAGE【Should】

### Goal

key 详情工具栏显示该 key 的内存占用(`MEMORY USAGE key SAMPLES 0`),人类可读格式(B/KB/MB),命令不可用时静默降级不报错。

### Current(文件 + 函数)

- `src/db/RedisClient.ts` `getKey`(L140–154):读 `TYPE`/`TTL`/值,无内存信息;`RedisKeyDetail`(`src/db/redisTypes.ts`)无 `memoryBytes` 字段。
- `src/webview/RedisBrowserPanel.ts` `redisGet` 等回包不含内存;`webview/views/RedisBrowser.vue` detail-toolbar 已展示 type/key/TTL,有现成落点。

### Implementation

1. `src/db/RedisClient.ts` `getKey`:并行(`Promise.all` 与现有 TTL 读取合并)执行 `client.call('MEMORY', 'USAGE', key, 'SAMPLES', '0')`,`Number()` 转换;命令报错(旧版本 / ACL 禁用 / 集群代理不支持)时 catch 返回 `undefined`,**不影响主链路**。结果放入 `RedisKeyDetail.memoryBytes?: number`。
2. `src/db/redisTypes.ts`:`RedisKeyDetail` 增加 `memoryBytes?: number`。
3. `src/webview/RedisBrowserPanel.ts`:`redisKeyDetail` 回包透传 `memoryBytes`(若 RD-02 已抽 `postKeyDetail`,只改一处)。
4. `webview/stores/redisBrowser.ts`:`RedisKeyDetailState`/`RedisKeyDetailMessage` 增加字段并在 `applyKeyDetail` 落库;追加页(RD-02 `appended`)不覆盖已有值。
5. `webview/views/RedisBrowser.vue`:detail-toolbar 的 TTL 标签旁渲染 `<span class="detail-ttl-label" v-if="detail.memoryBytes !== undefined">{{ t('Memory') }}: {{ formatBytes(detail.memoryBytes) }}</span>`;`formatBytes` 放 `webview/utils/formatBytes.ts`(新建,`< 1024`→`B`,`< 1MB`→`KB` 一位小数,否则 `MB` 两位小数)。
6. i18n:`Memory` 标签进 `src/i18n/t.ts`。

### Files

- `src/db/RedisClient.ts`、`src/db/redisTypes.ts`、`src/webview/RedisBrowserPanel.ts`
- `webview/stores/redisBrowser.ts`、`webview/views/RedisBrowser.vue`、`webview/utils/formatBytes.ts`(新建)
- `src/i18n/t.ts`

### Tests

- `test/db/RedisClient.test.ts`:`getKey` 断言发出 `MEMORY USAGE <key> SAMPLES 0`;mock 抛错时 `memoryBytes === undefined` 且 detail 其余字段正常。
- 新建 `test/webview/formatBytes.test.ts`:0 / 512 / 2048 / 5 MB 边界断言。

### Acceptance

- 支持 MEMORY 命令的服务器:详情栏显示如 `Memory: 12.3 KB`。
- 不支持时无该标签、无错误提示,key 详情照常显示。

### Out of scope

- 库级 / 前缀级内存分析(MEMORY DOCTOR、大 key 扫描报表)。
- 定时刷新内存值。

### Skip-if

- `RedisKeyDetail` 已含 `memoryBytes` —— 跳过。

### Depends-on

- 建议在 TASK-RD-02 之后实施(两者都改 `getKey` 与 `redisKeyDetail` 回包,先后实施可避免冲突);无功能性硬依赖。

---

## 附:实施顺序建议

```
RD-01(恢复面板 UI)──┐
RD-03(写入正确性) ──┼─ 可并行
RD-05(CLI 防护)   ──┤
RD-06(树截断/清理)──┘
        ↓
RD-02(集合分页)
        ↓
RD-04(集合写入 + 新建 Key,复用 RD-02 的刷新语义)
        ↓
RD-07 / RD-08(Should,收尾)
```

每个任务完成后:`npm test` 全绿 → 提交(一个任务一个 commit,message 前缀 `feat(redis):` / `fix(redis):`)。
