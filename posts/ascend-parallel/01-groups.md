# 什么是通信域

一个推理作业有三个进程，进程 0 和进程 2 需要交换 NPU 上的数据。PyTorch 可以为这两个进程创建一个**进程组**（process group）。HCCL 为这两个进程使用的 NPU 建立**通信域**（communicator），管理设备的域内 rank 和收发数据所需的资源。[PyTorch 进程组](https://docs.pytorch.org/docs/2.10/distributed.html#groups) · [HCCL 术语说明](https://www.hiascend.com/doc_center/source/zh/CANNCommunityEdition/800alpha003/devguide/hccl/hcclug/hcclug_000002.html)

## 默认组和子组各有哪些成员？

三个进程都属于 PyTorch 的默认进程组 WORLD。进程 0 和进程 2 另组成一个子组。

<figure><a href="assets/comm-world-subgroup.svg"><img src="assets/comm-world-subgroup.svg" alt="默认组 WORLD 包含进程 0、1、2。子组包含其中的进程 0 和进程 2。"></a><figcaption><a download href="assets/comm-world-subgroup.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

进程在 WORLD 中的编号叫**全局 rank**。默认组初始化后，用 new_group 创建子组。

```python
sub_group = dist.new_group(ranks=[0, 2], backend="gloo")
```

参数 ranks 指定子组成员的全局 rank。[PyTorch 的建组接口](https://docs.pytorch.org/docs/2.10/distributed.html#torch.distributed.new_group)

**Gloo** 是 PyTorch 支持的通信后端。进程组确定哪些进程参加通信，后端负责实际收发数据。创建 sub_group 时，参数 backend 选用 Gloo，用来在这个子组内传递 CPU 张量。vLLM 创建 CPU 进程组时也指定了 Gloo。[PyTorch 的后端说明](https://docs.pytorch.org/docs/2.10/distributed.html#which-backend-to-use) · [vLLM 创建 CPU 进程组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/distributed/parallel_state.py#L508-L513)

## 进程 2 在两个组里的 rank 分别是多少？

每个组都从 0 开始给自己的成员编号。进程 2 排在子组成员名单的第二位，因此它在子组里的 rank 是 1。

<figure><a href="assets/comm-member-index.svg"><img src="assets/comm-member-index.svg" alt="按行对照同一个进程的编号。进程 2 在 WORLD 中是 rank 2，在子组中是 rank 1。"></a><figcaption><a download href="assets/comm-member-index.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

要查进程 2 在子组中的 rank，传入子组和全局 rank 2。

```python
dist.get_group_rank(group=sub_group, global_rank=2)
```

返回值是 1。[PyTorch 的 rank 转换接口](https://docs.pytorch.org/docs/2.10/distributed.html#torch.distributed.get_group_rank)

## HCCL 怎样根据进程组建立通信域？

进程 0 先从 HCCL 取得一份初始化信息。进程 2 也需要这份信息，两个进程才能建立同一个 HCCL 通信域。建域前，进程 0 用前面创建的子组 sub_group 把这份信息发给进程 2。[HCCL 建域接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/900/API/hcclug/hcclcpp_07_0006.html)

```python
dist.broadcast(tensor, src=0, group=sub_group)
```

sub_group 指定这次分发的范围。src 填发送方的全局 rank 0。tensor 是存放 root_info 字节的 CPU 张量。[vLLM Ascend 分发初始化信息](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/distributed/device_communicators/pyhccl.py#L98-L113)

两个进程拿到同一份初始化信息后，分别调用 HCCL 建域。

```python
# 进程 0
comm = hccl.hcclCommInitRank(2, root_info, 0)

# 进程 2
comm = hccl.hcclCommInitRank(2, root_info, 1)
```

两个进程都传入子组的成员数 2 和同一份 root_info，最后一个参数填各自的子组 rank。

HCCL 给每个进程返回一个通信域句柄 comm。后续收发时，两个进程各用自己的句柄，指定同一个通信域。[vLLM Ascend 的接口封装](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/distributed/device_communicators/pyhccl_wrapper.py#L218-L228)

<figure><a href="assets/comm-group-to-hccl.svg"><img src="assets/comm-group-to-hccl.svg" alt="进程 0 通过子组 sub_group 把 root_info 传给进程 2。两者各自用组内 rank 0 和 1 初始化 HCCL，拿到指向同一个通信域的句柄。"></a><figcaption><a download href="assets/comm-group-to-hccl.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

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
