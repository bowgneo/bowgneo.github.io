# 什么是通信域

进程 0 和进程 2 先通过 PyTorch 的**进程组**（process group）在 CPU 侧共享建域信息，再用建好的 **HCCL 通信域**（communicator）收发 NPU 张量。HCCL 通信域管理设备的域内 rank 和通信所需的资源。[PyTorch 进程组](https://docs.pytorch.org/docs/2.10/distributed.html#groups) · [HCCL 术语说明](https://www.hiascend.com/doc_center/source/zh/CANNCommunityEdition/800alpha003/devguide/hccl/hcclug/hcclug_000002.html)

## 默认组和子组各有哪些成员？

PyTorch 的默认进程组 WORLD 包含进程 0、1 和 2。进程 0 和进程 2 另组成一个子组。

<figure><a href="assets/comm-world-subgroup.svg"><img src="assets/comm-world-subgroup.svg" alt="默认组 WORLD 包含进程 0、1、2。子组包含其中的进程 0 和进程 2。"></a><figcaption><a download href="assets/comm-world-subgroup.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

进程在 WORLD 中的编号叫**全局 rank**。默认组初始化后，用 new_group 创建子组。

```python
sub_group = dist.new_group(ranks=[0, 2], backend="gloo")
```

参数 ranks 指定子组成员的全局 rank。[PyTorch 的建组接口](https://docs.pytorch.org/docs/2.10/distributed.html#torch.distributed.new_group)

参数 backend 选择通信后端。子组 sub_group 使用 **Gloo** 收发 CPU 张量，vLLM 的 CPU 进程组也使用 Gloo。[PyTorch 的后端说明](https://docs.pytorch.org/docs/2.10/distributed.html#which-backend-to-use) · [vLLM 创建 CPU 进程组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/distributed/parallel_state.py#L508-L513)

## 进程 2 在两个组里的 rank 分别是多少？

每个组都从 0 开始给自己的成员编号。进程 2 排在子组成员名单的第二位，因此它在子组里的 rank 是 1。

<figure><a href="assets/comm-member-index.svg"><img src="assets/comm-member-index.svg" alt="按行对照同一个进程的编号。进程 2 在 WORLD 中是 rank 2，在子组中是 rank 1。"></a><figcaption><a download href="assets/comm-member-index.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

要查进程 2 在子组中的 rank，传入子组和全局 rank 2。

```python
dist.get_group_rank(group=sub_group, global_rank=2)
```

返回值是 1。[PyTorch 的 rank 转换接口](https://docs.pytorch.org/docs/2.10/distributed.html#torch.distributed.get_group_rank)

## HCCL 怎样根据进程组建立通信域？

进程 0 从 HCCL 取得建域信息，再通过 sub_group 发给进程 2。[普通进程组的分发源码](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/distributed/device_communicators/pyhccl.py#L98-L113)

```python
dist.broadcast(tensor, src=0, group=sub_group)
```

这次广播在 sub_group 内进行，src 填发送方的全局 rank 0。

两个进程用同一份信息调用 hcclCommInitRank 建域。[vLLM Ascend 建域源码](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/distributed/device_communicators/pyhccl.py#L117-L121) · [HCCL 建域接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/900/API/hcclug/hcclcpp_07_0006.html)

```python
self.comm: hcclComm_t = self.hccl.hcclCommInitRank(self.world_size, self.unique_id, self.rank)
```

self.unique_id 保存前面通过 CPU 张量 tensor 分发的建域信息，对应 HCCL 的 rootInfo。self.world_size 是子组的成员数，self.rank 是当前进程在子组里的编号。[建域封装](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/distributed/device_communicators/pyhccl_wrapper.py#L223-L228)

建域返回的句柄保存在各进程的 self.comm 中。后续的 **NPU 通信** 由 HCCL 执行，两个进程用各自的句柄指定同一个域，收发 NPU 上的张量。

<figure><a href="assets/comm-group-to-hccl.svg"><img src="assets/comm-group-to-hccl.svg" alt="进程 0 通过子组 sub_group，用 Gloo 把 CPU 上的建域信息传给进程 2。两个进程建域并各自得到一个 comm，然后在同一个 HCCL 通信域内收发 NPU 上的张量。"></a><figcaption><a download href="assets/comm-group-to-hccl.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

进程 0 向进程 2 发送数据时，两端都要指定通信域和对方的域内 rank。进程 0 的发送目标是 rank 1，进程 2 的接收来源是 rank 0。

```cpp
// 进程 0
const uint32_t destRank = 1;
HcclSend(sendBuf, count, dataType, destRank, comm, stream);

// 进程 2
const uint32_t srcRank = 0;
HcclRecv(recvBuf, count, dataType, srcRank, comm, stream);
```

同一组成员可以创建多个通信域。要完成这次收发，两个进程的 comm 必须指向同一个域。[HCCL 发送接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/63RC1/modeldev/tfmigr1/tfmigr_hcclopbase_0015.html) · [HCCL 接收接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/63RC1/modeldev/tfmigr1/tfmigr_hcclopbase_0016.html)
