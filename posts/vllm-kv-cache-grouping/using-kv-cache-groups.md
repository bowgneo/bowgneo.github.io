# 从 KVCacheConfig 到 block table

EngineCore 拿到全模型的分组后，把缓存布局下发给各 Worker，再收集各 Worker 可用于 KV cache 的内存。`get_kv_cache_configs()` 根据分组、各 Worker 的 spec 和可用内存，为每个 Worker 生成一份 `KVCacheConfig`。[分组与配置的数据结构](kv-cache-grouping-rules.html#kv-cache-structures) · [下发布局与测量可用内存](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L292-L316) · [生成 Worker 配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L321-L323)

![EngineCore 下发缓存布局，测量各 Worker 的可用内存，再生成各 Worker 的配置](assets/49-worker-memory-and-config.svg)

## 按 Worker 筛选分组成员

`get_kv_cache_configs()` 按各 Worker 的 `worker_spec` 筛选每组的成员，只保留本 rank 的 cache entry。本地没有成员的组仍保留原组号，`layer_names` 为 `[]`。[按 Worker 筛选](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1505-L1508) · [两个 Worker 的分组结果](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/tests/v1/core/test_kv_cache_planning.py#L455-L472)

![两个 Worker 的本地分组，空组保留原来的位置](assets/46-local-group-pages.svg)

```python
def _project_kv_cache_groups_to_worker(
    global_kv_cache_groups: list[KVCacheGroupSpec],
    worker_spec: dict[str, KVCacheSpec],
) -> list[KVCacheGroupSpec]:
    # ...
    projected_groups: list[KVCacheGroupSpec] = []
    for group in global_kv_cache_groups:
        worker_layer_names = [
            layer_name for layer_name in group.layer_names if layer_name in worker_spec
        ]
        if len(worker_layer_names) == len(group.layer_names):
            projected_groups.append(group)
            continue
        group_spec = group.kv_cache_spec
        if worker_layer_names and isinstance(group_spec, UniformTypeKVCacheSpecs):
            group_spec = UniformTypeKVCacheSpecs(
                block_size=group_spec.block_size,
                kv_cache_specs={
                    layer_name: group_spec.kv_cache_specs[layer_name]
                    for layer_name in worker_layer_names
                },
            )
        projected_groups.append(
            KVCacheGroupSpec(
                worker_layer_names,
                group_spec,
                # ...
            )
        )
    return projected_groups
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1413-L1416) · [选出本地成员并确定组的 spec](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1431-L1451) · [返回本地分组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1456-L1458)

## 确定 block 数量并生成 `KVCacheConfig` <span id="worker-cache-config"></span>

vLLM-Ascend 的 builder 可以根据当前 Worker 的布局计算 `bytes_per_block`，即一个 block ID 对应的 KV cache 字节数。用该 Worker 可用于 KV cache 的字节数整除这个值，得到它的 `num_blocks`。[vLLM-Ascend 计算每个 ID 的字节数](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L154-L192)

Scheduler 分配的 block ID 必须在各 Worker 上都有效，因此最终取各份配置中最小的 `num_blocks`。例如，两个 Worker 分别能放 10 和 20 个 block，builder 先按各自的容量生成配置。第一份已经是 10，可以直接用。第二份按 10 个 block 重新计算 tensor 的大小和布局。[两个 Worker 的容量与最终配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/tests/v1/core/test_kv_cache_planning.py#L282-L308)

![EngineCore 计算各 Worker 的 block 数并生成配置](assets/45-worker-block-count-sequence.svg)

```python
def get_kv_cache_configs(
    vllm_config: VllmConfig,
    kv_cache_specs: list[dict[str, KVCacheSpec]],
    available_memory: list[int],
    global_kv_cache_groups: list[KVCacheGroupSpec],
) -> list[KVCacheConfig]:
    # ...
    for projected_groups, kv_cache_spec_one_worker, available_memory_one_worker in zip(
        projected_groups_per_worker, kv_cache_specs, available_memory
    ):
        # ...
        # 本 rank 每增加一个 block ID 需要多少字节
        bytes_per_block = _pool_bytes_per_block_from_builder(
            builder, vllm_config, projected_groups
        )
        # 用本 rank 的可用内存算出能容纳的 ID 数
        num_blocks = (
            available_memory_one_worker // bytes_per_block if projected_groups else 1
        )
        kv_cache_configs.append(
            builder.get_kv_cache_config_from_groups(
                vllm_config, projected_groups, num_blocks
            )
        )
    # ...
    # 各 rank 共用同一套 block ID
    min_num_blocks = min(
        kv_cache_config.num_blocks for kv_cache_config in kv_cache_configs
    )
    for i, kv_cache_config in enumerate(kv_cache_configs):
        if kv_cache_config.num_blocks == min_num_blocks:
            continue
        # ...
        # 容量较大的 rank 按最小值重新生成布局
        kv_cache_configs[i] = builder.get_kv_cache_config_from_groups(
            vllm_config,
            kv_cache_config.kv_cache_groups,
            min_num_blocks,
        )
    # ...
    return kv_cache_configs
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1461-L1466) · [遍历各 rank](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1562-L1564) · [计算容量并生成配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1568-L1578) · [取最小容量](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1583-L1588) · [按共同容量生成布局](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1591-L1595) · [返回配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1604-L1604)

### 一个 block ID 的内存开销

```python
def _pool_bytes_per_block_from_builder(
    builder: KVCacheConfigBuilder,
    vllm_config: VllmConfig,
    kv_cache_groups: list[KVCacheGroupSpec],
) -> int:
    # ...
    pool_bytes = builder._get_pool_bytes_per_block(vllm_config, kv_cache_groups)
    if pool_bytes is not None:
        return pool_bytes
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L265-L269) · [读取 builder 的结果](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L283-L285)

## Worker 按配置初始化 KV cache <span id="worker-cache-init"></span>

`EngineCore` 通过 Executor 下发各 rank 的 `KVCacheConfig`。每个 `NPUWorker` 收到自己的配置后，调用 `NPUModelRunner.initialize_kv_cache()` 初始化本地缓存。[EngineCore 下发配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L370-L372) · [Executor 调用 Worker](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/executor/abstract.py#L129-L132)

![vLLM-Ascend Model Runner V2 初始化 KV cache 并将缓存绑定到各层](assets/27-kv-cache-config.svg)

```python
    def initialize_from_config(self, kv_cache_config: KVCacheConfig) -> None:
        # ...
        self.model_runner.initialize_kv_cache(
            kv_cache_config,
            kv_cache_allocation_context=self._maybe_get_memory_pool_context(tag="kv_cache"),
        )
```

源码片段 [Worker 入口](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/worker.py#L1355-L1355) · [调用 NPUModelRunner](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/worker.py#L1393-L1396)

`NPUModelRunner` 通过 `super().initialize_kv_cache()` 执行已被 vLLM-Ascend 替换的父类方法 `GPUModelRunner.initialize_kv_cache()`。[调用父类方法](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/v2/model_runner.py#L464-L467)

```python
# patch_model_runner.py
from contextlib import AbstractContextManager

from vllm.v1.kv_cache_interface import KVCacheConfig
from vllm.v1.worker.gpu import model_runner as upstream
# ...

def initialize_kv_cache(
    self,
    kv_cache_config: KVCacheConfig,
    is_profiling: bool = False,
    kv_cache_allocation_context: AbstractContextManager | None = None,
) -> None:
    # ...
    with self.jit_warmup_registry.activate():
        kv_caches_dict = upstream.init_kv_cache(
            self.compilation_config.static_forward_context,
            self.kv_cache_config,
            self.device,
            self.kernel_block_sizes,
            self.vllm_config,
            kv_cache_allocation_context=kv_cache_allocation_context,
            block_tables=self.block_tables,
        )
    # ...

upstream.GPUModelRunner.initialize_kv_cache = initialize_kv_cache
```

源码片段 [导入](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_model_runner.py#L4-L7) · [vLLM-Ascend 的函数签名](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_model_runner.py#L27-L32) · [调用上游 init_kv_cache](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_model_runner.py#L196-L205) · [替换父类方法](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_model_runner.py#L247-L247)

### 将 KV cache tensor 绑定到 attention 层

`init_kv_cache()` 通过 vLLM-Ascend 覆写的两个函数分配 KV cache，并按层名将 tensor 绑定到 attention 层。[分配与绑定](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/attn_utils.py#L420-L443) · [按层名绑定](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_bind_kv_cache.py#L80-L85)

```python
# attn_utils.py
def init_kv_cache(
    forward_context: dict[str, Any],
    kv_cache_config: KVCacheConfig,
    device: torch.device,
    kernel_block_sizes: list[int],
    vllm_config: VllmConfig,
    kv_cache_allocation_context: AbstractContextManager | None = None,
    *,
    block_tables: "BlockTables | None" = None,
    attn_groups: Iterable[AttentionGroup] = (),
) -> dict[str, Any]:
    # ...
    kv_caches = allocate_kv_cache(
        kv_cache_config,
        device,
        vllm_config.cache_config.get_resolved_kv_cache_layout(),
        kernel_block_sizes,
    )
    # ...
    bind_kv_cache_to_layers(
        bindable_caches,
        forward_context,
        num_attn_module,
        kv_cache_groups=kv_cache_config.kv_cache_groups,
    )
    return kv_caches

# ...

# patch_attn_utils.py
vllm.v1.worker.gpu.attn_utils.allocate_kv_cache = allocate_kv_cache_main
# ...
vllm.v1.worker.gpu.attn_utils.bind_kv_cache_to_layers = bind_kv_cache_to_layers
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/attn_utils.py#L397-L407) · [分配缓存](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/attn_utils.py#L421-L426) · [按层绑定缓存](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/attn_utils.py#L438-L444) · [替换分配函数](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_attn_utils.py#L92-L92) · [替换绑定函数](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/patch/worker/patch_attn_utils.py#L101-L101)

## 请求执行时序

`NPUWorker` 把调度结果交给 `NPUModelRunner.execute_model()`，由它调用父类 `GPUModelRunner.execute_model()`。[Worker 调用 NPUModelRunner](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/worker.py#L1048-L1052) · [调用父类方法](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/v2/model_runner.py#L770-L779)

![从 Scheduler 分配 block ID 到 Worker 执行模型前向](assets/47-scheduled-block-access.svg)

```python
def execute_model(
    self,
    scheduler_output: SchedulerOutput,
    intermediate_tensors: IntermediateTensors | None = None,
    dummy_run: bool = False,
    # ...
) -> ModelRunnerOutput | IntermediateTensors | None:
    if not dummy_run:
        # ...
        self.add_requests(scheduler_output)
        self.update_requests(scheduler_output)
        # ...
        self.block_tables.apply_staged_writes()
    # ...
    if not dummy_run:
        # ...
        input_batch = self.prepare_inputs(
            scheduler_output, batch_req_state, batch_desc, num_active_loras
        )
        block_tables, slot_mappings = self.prepare_attn(input_batch)
    # ...
    slot_mappings_by_layer = build_slot_mappings_by_layer(
        slot_mappings, self.kv_cache_config
    )
    # ...
    attn_metadata = self.model_state.prepare_attn(
        input_batch,
        batch_desc.cg_mode,
        block_tables,
        slot_mappings,
        attn_groups,
        self.kv_cache_config,
        # ...
    )
    # ...
    with set_forward_context(
        attn_metadata,
        self.vllm_config,
        # ...
        slot_mapping=slot_mappings_by_layer,
        # ...
    ):
        # ...
        model_output = self.model(**model_inputs)
```

源码片段 [GPUModelRunner.execute_model](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1764-L1768) · [请求处理条件](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1774-L1775) · [处理本轮请求](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1780-L1781) · [更新 block table](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1786-L1786) · [处理非 dummy batch](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1856-L1856) · [准备输入、block_tables 和 slot_mappings](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1862-L1865) · [按层准备 slot_mapping](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1953-L1955) · [准备 attn_metadata](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1967-L1973) · [metadata 调用结尾](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1978-L1978) · [设置前向上下文](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L2068-L2070) · [传入各层的 slot_mapping](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L2077-L2077) · [进入前向上下文](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L2080-L2080) · [Eager 模型前向](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L2097-L2097)

Eager 模式下，各 KV cache group 的 `block table` 和 `slot_mapping` 通过前向上下文传给相应的层。

## EngineCore 下发各 KV cache group 的 block ID <span id="scheduled-block-ids"></span>

EngineCore 从各 Worker 的配置生成 Scheduler 使用的 `KVCacheConfig`。调度侧按其中的 `kv_cache_groups` 为每个 KV cache group 创建一个 manager，各 manager 共用一个 `BlockPool`。[生成调度侧配置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L334-L335) · [按组创建 manager](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_coordinator.py#L161-L175)

Scheduler 为每个请求按 KV cache group 列出 block ID，EngineCore 通过 Executor 将调度结果发给 Worker。新请求随 `scheduled_new_reqs` 下发，已有请求本轮新增的 ID 随 `scheduled_cached_reqs` 下发。[分组后的 ID 列表](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_manager.py#L93-L107) · [新请求的 block ID](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/sched/scheduler.py#L1645-L1652) · [已有请求的新增 ID](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/sched/scheduler.py#L1963-L1966) · [Executor 下发调度结果](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/executor/multiproc_executor.py#L406-L417)

```python
def step(self) -> tuple[dict[int, EngineCoreOutputs], bool]:
    # ...
    scheduler_output = self.scheduler.schedule(self._should_throttle_prefills())
    future = self.model_executor.execute_model(scheduler_output, non_block=True)
```

源码片段 [EngineCore.step](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L667-L667) · [调度与下发](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L677-L678)

## Worker 按照 group id 更新 block table <span id="request-block-table"></span>

每个 KV cache group 的 `block table` 一行对应一个请求。列号对应逻辑 block 编号，格内是物理 block ID。[按 group id 更新 block table](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/block_table.py#L125-L144)

![新请求 A 在第 0 行写入 3 和 5，已有请求 B 在第 4 行追加 9。省略号表示中间的请求行和逻辑 block 列。](assets/48-request-block-table-updates.svg)

`add_requests()` 从新请求 A 的第 0 列登记 `3`、`5`，`update_requests()` 在已有请求 B 的 `7` 后追加 `9`。在 `AscendBlockTables` 中，`append_block_ids()` 暂存改动，`apply_staged_writes()` 批量更新 NPU 上的 `block table`。[登记 block ID](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/v2/block_table.py#L117-L130) · [批量更新 block table](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/block_table.py#L146-L158)

```python
def add_requests(self, scheduler_output: SchedulerOutput) -> None:
    for new_req_data in scheduler_output.scheduled_new_reqs:
        # ...
        self.block_tables.append_block_ids(
            req_index, new_req_data.block_ids, overwrite=True
        )

# ...

def update_requests(self, scheduler_output: SchedulerOutput) -> None:
    # ...
    reqs = scheduler_output.scheduled_cached_reqs
    num_computed_tokens_np = self.req_states.num_computed_tokens_np
    for req_id, num_computed_tokens, req_new_block_ids in zip(
        reqs.req_ids, reqs.num_computed_tokens, reqs.new_block_ids
    ):
        req_index = self.req_states.req_id_to_index[req_id]
        num_computed_tokens_np[req_index] = num_computed_tokens
        if req_new_block_ids is not None:
            self.block_tables.append_block_ids(
                req_index, req_new_block_ids, overwrite=False
            )
```

源码片段 [add_requests](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1215-L1216) · [新请求从行首写](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1251-L1253) · [update_requests](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1270-L1270) · [已有请求追加新块](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/worker/gpu/model_runner.py#L1272-L1282)
