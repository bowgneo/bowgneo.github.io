# vLLM KV cache 分组机制

基于 vLLM `releases/v0.33.0` 与 vLLM-Ascend `releases/v0.33.0rc`。Worker 使用 Model Runner V2。

从 PagedAttention 的 block 读写出发，理解 Full 和 SWA 为什么要分组。

## 通用机制

1. [为什么要给 KV cache 分组](01-grouping-basics.md)

   看懂 `block table`、`KVCacheSpec` 和 Worker 收集 cache entry 的过程。

2. [vLLM-Ascend 的 KV cache 分组](kv-cache-grouping-rules.md)

   从 KVCacheConfig 和 KVCacheSpec 的关系讲起，追踪 EngineCore 怎样汇总 spec，以及 vLLM-Ascend 怎样为模型分组。

3. [从 KVCacheConfig 到 block table](using-kv-cache-groups.md)

   看 EngineCore 怎样为各 Worker 生成配置、Scheduler 怎样按组分配 block ID，以及 Worker 怎样更新 `block table`。
