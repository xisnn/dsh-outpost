# 运行环境兼容性

记录「本地跑得过、CI 挂掉」这类问题的成因、排查方法、以及怎么防。

---

## 为什么会遇到

CI 用 **Node 20**，本地开发常用 **Node 24**。这两者有几个致命差异：

| 能力 | Node 20 | Node 22 | Node 24 |
|---|---|---|---|
| 全局 `WebSocket` | ❌ | ✅（22+） | ✅ |
| 直接 `import './x.ts'` | ❌ | ⚠️ 需 `--experimental-strip-types` | ✅ 默认 |
| `node --require` | ✅ | ✅ | ✅ |

**这两项差异都真实踩过**，各导致一次 CI 构建失败。

---

## 踩过的两次

### 第一次：`WebSocket is not defined`

```
build/10_Integration tests
  FAIL  WS：带 cookie 能建连 — WebSocket is not defined
  ...（5 项全红）
```

**根因**：集成测试用全局 `WebSocket`，Node 20 没有（21+ 才有）。

**修复**：`tests/support/ws-compat.mjs` —— 用 `ws` 库实现同接口的构造器，
三个测试文件全部接上。

**为什么一律用兼容层而不是「有原生就用原生」**：
Node 21+ 的原生 WebSocket **不支持第三个参数传 header**（那是 RN 扩展），
而审批网关必须带 `X-DSH-Device-ID`。所以统一换成 `ws` 版。

### 第二次：`ERR_UNKNOWN_FILE_EXTENSION: .ts`

```
build/10_Integration tests
> node tests/integration-product.mjs
TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts"
  for .../src/core/transport/index.ts
```

**根因**：`integration-product.mjs` 要 `import` 真实的 `.ts` 源码，
但 package.json 里写的是 `node tests/integration-product.mjs`。

Node 24 原生支持 `.ts`（类型剥离），Node 20 不支持。

**修复**：改用 `tsx` 启动（项目已有依赖，用 esbuild 转译，不依赖 Node 原生能力）。

---

## 在本地复查

在目标 Node.js 版本下进入 rurea-mobile，执行 `npm ci` 和 `npm test`。涉及 TypeScript 源文件的测试使用 tsx 加载。上面的两个案例来自旧版 DSH 集成测试，相关套件已移除。

## 历史

| 版本 | 问题 | 修复 |
|---|---|---|
| v0.15.0 | `WebSocket is not defined`（Node 20 没有全局 WebSocket） | `ws-compat.mjs` |
| v0.15.1 | 修了第一个但引入 `ERR_UNKNOWN_FILE_EXTENSION`（用 node 跑 import .ts 的测试） | 改用 `tsx` |
