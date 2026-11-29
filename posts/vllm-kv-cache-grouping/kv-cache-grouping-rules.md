# vLLM-Ascend 的 KV cache 分组

分组的输入是 Worker 返回的 cache entry。每条 entry 包含一个 `layer_name` 和对应的 `KVCacheSpec`。[Worker 怎样收集 spec](01-grouping-basics.html#section-4)

## 分组与配置的数据结构 <span id="kv-cache-structures"></span>

```python
@dataclass
class KVCacheConfig:
    num_blocks: int
    kv_cache_tensors: list[KVCacheTensor]
    kv_cache_groups: list[KVCacheGroupSpec]
```

`num_blocks` 记录 block ID 的总数。`kv_cache_groups` 保存分组，`kv_cache_tensors` 保存内存布局。[配置字段](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L1525-L1533)

```python
@dataclass
class KVCacheGroupSpec:
    layer_names: list[str]
    kv_cache_spec: KVCacheSpec
```

`layer_names` 记录共用一张 `block table` 的 entry 名，该组的 `block_size` 由 `kv_cache_spec` 给出。使用 `UniformTypeKVCacheSpecs` 时，组内各条 entry 的规格也按名字保存。[分组字段](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L1504-L1513) · [按成员保存规格](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L1363-L1370)

```python
@dataclass(frozen=True)
class KVCacheSpec:
    block_size: int

    @property
    def page_size_bytes(self) -> int:
        raise NotImplementedError
```

`block_size` 是一个 block 覆盖的 token 数，`page_size_bytes` 是一页的字节数。[block_size](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L201-L206) · [page_size_bytes](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L258-L266)

```python
@dataclass
class KVCacheTensor:
    size: int
    layers: list[str]
    layer_stride: int
    block_stride: int
    offset: int = 0
```

`size` 是底层内存的字节数，`offset` 是 `layers` 中首条 entry 的首块偏移。用 entry 在 `layers` 里的下标 `i` 和 `block_id` 计算页起点的字节偏移。[布局字段与页偏移](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L1474-L1494)

```text
offset + i × layer_stride
       + block_id × block_stride
```

![KVCacheConfig 的分组列表、布局列表和组规格](assets/50-kv-cache-structures.svg)

## EngineCore 汇总各 Worker 的缓存规格

EngineCore 启动时从各 Worker 收集 `KVCacheSpec`，据此确定哪些模块共用一张 `block table`。[收集 spec](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L251-L258) · [布局与分组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L282-L296)

![EngineCore 收集各 Worker 的 spec，由 builder 生成全模型分组](assets/28-kv-cache-grouping-sequence.svg)

`get_global_kv_cache_groups()` 按 `layer_name` 汇总各 Worker 返回的 spec。同一个 `layer_name` 只登记一份，多个 Worker 上报的 spec 必须一致。[汇总各 Worker 的 spec](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1616-L1628)

```python
def get_global_kv_cache_groups(
    vllm_config: VllmConfig,
    kv_cache_specs: list[dict[str, KVCacheSpec]],
) -> list[KVCacheGroupSpec]:
    # ...
    builder = get_kv_cache_config_builder(vllm_config)
    # ...
    merged_kv_cache_specs: dict[str, KVCacheSpec] = {}
    for kv_cache_spec_one_worker in kv_cache_specs:
        for layer_name, layer_spec in kv_cache_spec_one_worker.items():
            if layer_name not in merged_kv_cache_specs:
                merged_kv_cache_specs[layer_name] = layer_spec
            else:
                assert merged_kv_cache_specs[layer_name] == layer_spec, (
                    "The KV cache specs for the same layer are different "
                    "across workers. This is not supported yet."
                )
    # ...
    global_kv_cache_groups = get_kv_cache_groups_from_builder(
        builder, vllm_config, merged_kv_cache_specs
    )
    # ...
    return global_kv_cache_groups
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1607-L1610) · [获取 builder](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1614-L1614) · [汇总 spec](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1619-L1628) · [调用分组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1646-L1648) · [返回结果](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1657-L1657)

`get_kv_cache_groups_from_builder()` 把汇总的 spec 交给当前平台的 builder，得到全模型的 `list[KVCacheGroupSpec]`。每一项记录一个 KV cache group 的成员和缓存规格。[分组结果的字段](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/kv_cache_interface.py#L1504-L1513)

```python
def get_kv_cache_groups_from_builder(
    builder: KVCacheConfigBuilder,
    vllm_config: VllmConfig,
    kv_cache_spec: dict[str, KVCacheSpec],
) -> list[KVCacheGroupSpec]:
    # ...
    groups = builder.get_kv_cache_groups(vllm_config, kv_cache_spec)
    _check_exact_partition(groups, kv_cache_spec)
    return groups
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1203-L1207) · [调用 builder 并返回分组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_planning.py#L1213-L1215)

## vLLM-Ascend 为模型选择分组规则

`NPUPlatform` 在 `vllm_ascend/platform.py` 中指定 KV cache 分组使用 `AscendKVCacheConfigBuilder`。

```python
class NPUPlatform(Platform):
    # ...
    @classmethod
    def get_kv_cache_config_builder_cls(cls, vllm_config: VllmConfig) -> str:
        return "vllm_ascend.core.kv_cache_config_builder.AscendKVCacheConfigBuilder"
```

源码片段 [NPUPlatform](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/platform.py#L108-L108) · [指定 vLLM-Ascend 的 builder](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/platform.py#L129-L131)

开始分组时，`get_kv_cache_config_builder()` 读取当前平台返回的类路径，创建 `AscendKVCacheConfigBuilder` 实例。

```python
def get_kv_cache_config_builder(
    vllm_config: "VllmConfig",
) -> KVCacheConfigBuilder:
    # ...
    from vllm.platforms import current_platform

    builder_cls = resolve_obj_by_qualname(
        current_platform.get_kv_cache_config_builder_cls(vllm_config)
    )
    return builder_cls()
```

源码片段 [函数签名](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_config_builder.py#L87-L89) · [按平台创建 builder](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/core/kv_cache_config_builder.py#L98-L103)

vLLM-Ascend 为部分模型和缓存布局提供专用分组规则。`get_kv_cache_groups()` 根据模型配置和缓存规格选择适用的规则，未匹配时交给 vLLM 的默认 builder。

```python
class AscendKVCacheConfigBuilder(DefaultKVCacheConfigBuilder):
    # ...
    def get_kv_cache_groups(
        self,
        vllm_config: VllmConfig,
        kv_cache_spec: dict[str, KVCacheSpec],
    ) -> list[KVCacheGroupSpec]:
        # ...
        if vllm_config.model_config.hf_config.model_type == "kimi_k31":
            return paired_sfa_cache_groups(vllm_config, kv_cache_spec)
        step5_groups = get_step5_kv_cache_groups(vllm_config, kv_cache_spec, super().get_kv_cache_groups)
        if step5_groups is not None:
            return step5_groups
        # ...
        if any(is_glm5_next_cache_spec(spec) for spec in kv_cache_spec.values()):
            return get_glm5_next_kv_cache_groups(vllm_config, kv_cache_spec)

        qwen4_exp_groups = get_qwen4_exp_kv_cache_groups(vllm_config, kv_cache_spec, super().get_kv_cache_groups)
        if qwen4_exp_groups is not None:
            return qwen4_exp_groups

        if is_deepseek_v41_cache(kv_cache_spec):
            return make_cache_groups(group_cache_specs(kv_cache_spec))

        grouped_specs = group_and_unify_kv_cache_specs(kv_cache_spec)
        if grouped_specs is not None and len(grouped_specs) >= 2:
            # ...
            return _get_kv_cache_groups_uniform_groups(grouped_specs)

        kimi_k3_groups = _get_kimi_k3_dspark_mixed_kv_cache_groups(kv_cache_spec)
        if kimi_k3_groups is not None:
            return kimi_k3_groups

        return super().get_kv_cache_groups(vllm_config, kv_cache_spec)
```

源码片段 [vLLM-Ascend 的 builder](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L83-L83) · [分组方法](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L86-L90) · [Kimi K3.1 与 Step5](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L97-L101) · [GLM-Next 到混合页大小分组](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L107-L118) · [返回分组或调用父类](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/core/kv_cache_config_builder.py#L121-L127)
