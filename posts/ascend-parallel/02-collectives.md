# 集合通信原语

HCCL 集合通信由同一个通信域的所有成员共同执行。下面的通信域有 4 个成员，编号为 rank 0 到 rank 3。[HCCL 集合通信原语](https://www.hiascend.com/doc_center/source/zh/canncommercial/80RC3/developmentguide/hccl/hcclug/hcclug_000004.html)

## Broadcast

**Broadcast** 把源 rank 的数据复制给同一通信域里的其他成员。四个 rank 都传入自己的缓冲区和通信域句柄。rank 0 广播数值 7 后，四个缓冲区里都是 7。

<figure><a href="assets/collective-broadcast.svg"><img src="assets/collective-broadcast.svg" alt="四个 rank 各持有同一通信域的本地句柄。HcclBroadcast 把 rank 0 缓冲区中的 7 复制给 rank 1、2 和 3。"></a><figcaption><a download href="assets/collective-broadcast.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## AllGather

每个 rank 提供一段输入。**AllGather** 按域内 rank 的顺序拼接这些输入，每个 rank 都得到完整结果。四个 rank 分别提供 1、2、3 和 4，拼接后每个 rank 都拿到这四个数。

<figure><a href="assets/collective-all-gather.svg"><img src="assets/collective-all-gather.svg" alt="AllGather 将 rank 0 到 rank 3 的输入按顺序拼接。四个 rank 都得到 1、2、3、4。"></a><figcaption><a download href="assets/collective-all-gather.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## Scatter

**Scatter** 把源 rank 的输入均分，再按 rank 顺序分配。图中每段只有一个数。rank 0 留下 1，rank 1、2、3 分别收到 2、3、4。

<figure><a href="assets/collective-scatter.svg"><img src="assets/collective-scatter.svg" alt="Scatter 将 rank 0 的输入均分成四段，rank 0 到 rank 3 的输出依次是 1、2、3、4。"></a><figcaption><a download href="assets/collective-scatter.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## Reduce

**归约**把各 rank 在同一位置上的值合成一个值。用求和（SUM）归约时，第一项由 1、5、9、13 相加得到 28，其余三项分别得到 32、36 和 40。**Reduce** 把完整结果交给指定的根 rank，图中是 rank 0。

<figure><a href="assets/collective-reduce.svg"><img src="assets/collective-reduce.svg" alt="Reduce 对 rank 0 到 rank 3 的输入逐元素求和。完整结果 28、32、36、40 只写到 rank 0 的输出。"></a><figcaption><a download href="assets/collective-reduce.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## AllReduce

**AllReduce** 把完整的归约结果交给所有 rank。图中四份输入逐元素求和（SUM），每个 rank 都得到 28、32、36 和 40。

<figure><a href="assets/collective-all-reduce.svg"><img src="assets/collective-all-reduce.svg" alt="AllReduce 对四份输入逐元素求和。四个 rank 都得到 28、32、36、40。"></a><figcaption><a download href="assets/collective-all-reduce.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## ReduceScatter

**ReduceScatter** 把归约结果均分，按顺序分给各 rank。rank 2 的输出对应第三段。图中每段只有一个数，rank 2 得到的 36 来自四份输入的第三项 3、7、11 和 15。

<figure><a href="assets/collective-reduce-scatter.svg"><img src="assets/collective-reduce-scatter.svg" alt="ReduceScatter 对四份输入逐元素求和，将结果的四段分别交给 rank 0 到 rank 3，输出依次是 28、32、36、40。"></a><figcaption><a download href="assets/collective-reduce-scatter.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## AlltoAll

**AlltoAll** 将每个 rank 的输入切成等长的数据段，每段对应一个目标 rank。接收时按来源 rank 的顺序拼接各段。图中 rank 2 取到四份输入的第三项，输出依次是 3、7、11 和 15。[HCCL 的 AlltoAll 接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/900/API/hcclug/hcclcpp_07_0026.html)

<figure><a href="assets/collective-all-to-all.svg"><img src="assets/collective-all-to-all.svg" alt="每列对应一个 rank。输入缓冲区按目标 rank 排列各段，输出缓冲区按来源 rank 排列各段。rank 2 得到 3、7、11、15。"></a><figcaption><a download href="assets/collective-all-to-all.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## AlltoAllV

**AlltoAllV** 允许发往各 rank 的数据段长度不同，也可以是 0。图中 rank 2 从 rank 1 收到 6 和 7，保留自己的 11，再从 rank 3 收到 15 和 16。rank 0 发给 rank 2 的数据量为 0。HCCL 接口用计数和偏移量指定每一段的长度与位置。[HCCL 的 AlltoAllV 接口](https://www.hiascend.com/doc_center/source/zh/canncommercial/900/API/hcclug/hcclcpp_07_0027.html)

<figure><a href="assets/collective-all-to-all-v.svg"><img src="assets/collective-all-to-all-v.svg" alt="每列对应一个 rank，每个色块对应一段数据，横杠表示空段。rank 2 的接收缓冲区按来源 rank 排列，依次为 6、7、11、15、16。"></a><figcaption><a download href="assets/collective-all-to-all-v.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## AllReduce 的两阶段实现

先做 ReduceScatter，四个 rank 分别得到 28、32、36 和 40。再对这四段做 AllGather，每个 rank 都拿到完整的求和结果。HCCL 的 Ring AllReduce 就分成这两个阶段。[HCCL 的 Ring 算法](https://www.hiascend.com/doc_center/source/zh/canncommercial/900/API/hcclug/hcclug_000117.html)

<figure><a href="assets/collective-all-reduce-steps.svg"><img src="assets/collective-all-reduce-steps.svg" alt="先做 ReduceScatter，四个 rank 各得到求和结果的一段。再做 AllGather，每个 rank 都得到完整结果 28、32、36、40。"></a><figcaption><a download href="assets/collective-all-reduce-steps.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>
