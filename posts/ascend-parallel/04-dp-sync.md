# MoE 推理中的 DP 同步与 Dummy Forward

以 **DP 4、TP 1** 部署 MoE 模型，四个 DP 实例各使用一张 NPU。API server 把请求 1 交给 DP rank 0，其余三个实例都没有收到请求。**为什么 NPU 1 也在执行前向？**

在这套部署中，MoE 层需要四张 NPU 共同执行集合通信。如果 NPU 1 跳过这一层，其余三张 NPU 就无法完成通信。四个实例可以分别调度自己的请求，但要一起决定何时停止前向。对于 dense 模型，空闲的 DP 实例可以直接等待下一个请求。[MoE 层的通信要求](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/docs/serving/data_parallel_deployment.md#L7-L15) · [两类模型的执行路径](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L1545-L1556)

## DP 同步的是什么？

使用 `mp` 后端时，每个 DP 实例的 **EngineCore** 进程负责调度请求，**NPUWorker** 进程负责在对应的 NPU 上执行模型。四个实例共用一个 **DP Coordinator** 进程。它运行在 DP rank 0 所在的节点上，负责唤醒空闲的 EngineCore。[进程布局](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/docs/serving/data_parallel_deployment.md#L13-L15) · [Coordinator 的启动位置](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/utils.py#L1231-L1237)

<figure id="dp-processes"><a href="assets/dp-instance-processes.svg"><img src="assets/dp-instance-processes.svg" width="620" height="627" alt="四个 DP 实例各有一个 EngineCore 和一个 NPUWorker。API server 与 DP Coordinator 是两个独立进程。"></a><figcaption><a download href="assets/dp-instance-processes.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

DP rank 1 的队列为空，只能说明它没有本地请求。要判断整组能否停止前向，四个 EngineCore 需要同步**各自是否还有未完成的请求**。

同步时，每个 EngineCore 在 CPU 张量中记录本地请求状态，有未完成的请求就填 1，否则填 0。四个 EngineCore 在 **Gloo** 进程组内执行 **AllReduce（SUM）**。每个成员都能得到相同的总和，表示仍有未完成请求的实例数。[Gloo 进程组](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/config/parallel.py#L733-L745) · [请求状态的归约](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/config/parallel.py#L869-L894) · [CPU 求和实现](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/distributed/utils.py#L62-L103)

下图只画出请求状态这一项。**DP rank 1 两次的本地状态都是 0，为什么一次继续运行，另一次可以停下？**

- 请求 1 还在处理时，四个实例的输入依次是 1、0、0、0。总和为 **1**，DP rank 1 还要参与下一次前向。
- 请求 1 已经完成且没有新请求时，四个实例的输入都是 0。总和为 **0**，四个实例都可以停止前向。

<figure id="dp-state"><a href="assets/dp-cpu-state-reduce.svg"><img src="assets/dp-cpu-state-reduce.svg" width="630" height="769" alt="DP rank 1 两次的本地值都是 0。第一次 AllReduce 的结果为 1，它继续运行。第二次结果为 0，它才回到空闲状态。"></a><figcaption><a download href="assets/dp-cpu-state-reduce.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## 从请求分发到 Dummy Forward

### 谁唤醒 DP rank 1？

四个实例都在等待请求时，API server 把请求 1 发给 DP rank 0。DP rank 0 的 EngineCore 将请求加入队列，开始运行，并通过 ZeroMQ 向 DP Coordinator 发送 `start_wave`。[请求分发](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core_client.py#L1607-L1615) · [EngineCore 通知 Coordinator](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2372-L2385)

DP Coordinator 随即通过 ZeroMQ 向四个 EngineCore 广播唤醒通知 `START_DP_WAVE`。DP rank 0 已经在运行。DP rank 1、2、3 收到通知后也从空闲（Idle）转为运行（Running），各自的请求队列仍然为空。[Coordinator 发送通知](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/coordinator.py#L446-L456) · [EngineCore 处理通知](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2418-L2434)

<figure id="dp-start-wave"><a href="assets/dp-start-wave.svg"><img src="assets/dp-start-wave.svg" width="626" height="610" alt="API server 将请求 1 发给 DP rank 0。DP rank 0 的 EngineCore 通知 Coordinator，Coordinator 再通过 ZeroMQ 唤醒其余三个 EngineCore。"></a><figcaption><a download href="assets/dp-start-wave.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

### 没有请求，NPU 1 用什么做前向？

DP rank 1 的 EngineCore 通过 RPC 调用本地 NPUWorker 的 `execute_dummy_batch`。NPUWorker 随后调用 Model Runner 的 `_dummy_run`，用本地构造的 dummy batch 执行一次前向。这个过程称为 **dummy forward**。[EngineCore 发起调用](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L1082-L1083) · [RPC 调用](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/executor/abstract.py#L293-L294) · [NPUWorker 执行前向](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/worker.py#L1484-L1496)

执行到同一个 MoE 层时，NPU 0 正在处理请求 1，NPU 1、2、3 正在执行 dummy forward。四张 NPU 都能参加这一层的 **HCCL 集合通信**。请求 1 的调度和输出仍由 DP rank 0 负责。[HCCL 初始化](https://github.com/vllm-project/vllm-ascend/blob/c64ace678d12d5a48671d929c76f723f8158876c/vllm_ascend/worker/worker.py#L1498-L1517)

<figure id="dummy-forward"><a href="assets/dp-dummy-forward.svg"><img src="assets/dp-dummy-forward.svg" width="629" height="580" alt="DP rank 0 调度请求 1，其余三个 EngineCore 各自让本地 NPUWorker 执行 dummy forward。四张 NPU 在 MoE 层参加同一次 HCCL 集合通信。"></a><figcaption><a download href="assets/dp-dummy-forward.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

`executed` 表示本次是否为本地请求调度了至少一个 token。DP rank 1 没有本地请求，因此 `executed` 为 `False`。[判断条件](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L667-L697)

- **整组空闲**。EngineCore 等待新请求或唤醒通知。
- **整组运行**。收到 Coordinator 的唤醒通知后，DP rank 1 将 `engines_running` 设为 `True`。只要 `model_executor` 未休眠，EngineCore 就调用 `execute_dummy_batch()`，让 NPU 1 参与这次前向。[处理唤醒通知](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2421-L2434) · [DPEngineCoreProc](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2281-L2283) · [主循环中的判断](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2465-L2517)

```python
class DPEngineCoreProc(EngineCoreProc):
    # ...
    def run_busy_loop(self):
        # ...
        while self._handle_shutdown():
            # ...
            executed = self._process_engine_step()
            # ...
            local_unfinished_reqs = self.scheduler.has_unfinished_requests()
            if not executed:
                if not local_unfinished_reqs and not self.engines_running:
                    continue
                elif not self.model_executor.is_sleeping:
                    with self.capture_iteration_details(None) as iteration_details:
                        self.execute_dummy_batch()
            # ...
            self.engines_running = self._has_global_unfinished_reqs(
                local_unfinished_reqs
            )
            # ...
```

## 四个实例什么时候停止前向？

每次调度后，EngineCore 都会检查本地是否还有请求。四个实例之间多久同步一次，取决于各自的前向计数 `step_counter`。正常前向和 dummy forward 都计一次。

整组从 Idle 转为 Running 时，四个 EngineCore 都从 0 开始计数。**第 1 次前向结束后立即同步**。如果还有未完成的请求，按默认配置，接下来在第 16、32、48 次前向结束后同步。间隔由 `dp_sync_interval` 控制，默认值为 16。[计数器初始值](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2299-L2306) · [默认间隔](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/config/parallel.py#L163-L164) · [同步条件](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2554-L2572)

```python
class DPEngineCoreProc(EngineCoreProc):
    # ...
    def _has_global_unfinished_reqs(self, local_unfinished: bool) -> bool:
        self.step_counter += 1

        # 未到同步点，继续运行
        if self.step_counter != 1 and self.step_counter % self.dp_sync_interval != 0:
            return True

        parallel_config = self.vllm_config.parallel_config
        has_unfinished, pause_consensus = parallel_config.sync_dp_state(
            self.dp_group,
            has_unfinished=local_unfinished,
            pending_pause=self.pending_pause,  # 正常运行时为 False
        )
        # ...
        return has_unfinished
```

**同一次同步中，四个 EngineCore 的前向计数相同，抵达时间可以不同。** 例如 DP rank 1 先完成第一次 dummy forward，它要等其余三个实例都参加第一次 AllReduce 才能继续。 [各实例的前向计数](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2455-L2462)

### 第 15 次前向结束后，为什么还要再做一次？

假设服务启动后只收到请求 1。DP rank 0 在第 15 次前向后完成了这个请求。此时四个实例都没有未完成的请求，但还没到下一次同步。**第 16 次前向，四个实例都执行 dummy forward。** 随后的 AllReduce 结果为 0，整组回到 Idle。[停止前向的条件](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2514-L2537)

<figure id="dp-timeline"><a href="assets/dp-forward-timeline.svg"><img src="assets/dp-forward-timeline.svg" width="628" height="954" alt="第 1 次前向后 AllReduce 的结果为 1。第 15 次前向后请求完成，第 16 次四个实例都执行 dummy forward。AllReduce 的结果为 0，整组回到 Idle，step_counter 清零。"></a><figcaption><a download href="assets/dp-forward-timeline.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

### DP 组回到空闲时，两个计数器怎样变化？

DP 组每次从 Idle 转为 Running，就开始一个新的 **wave**。整组回到 Idle 时，这个 wave 结束。每个 EngineCore 都用 `current_wave` 记录整组的 wave 编号，用 `step_counter` 记录这一轮已执行的前向步数。两个计数器的初始值都是 0。[初始值](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2303-L2306) · [vLLM 对 wave 编号的定义](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/coordinator.py#L33-L49)

第一次进入 Running 时，四个 EngineCore 的 `current_wave` 都是 0。第 16 次前向后，AllReduce 的结果决定这一轮是否结束。

- **结果为 0**，整组回到 Idle。`step_counter` 清零，`current_wave` 加到 1。下次进入 Running 时，直接沿用编号 1。
- **结果大于 0**，整组继续运行。`current_wave` 仍为 0，下一次前向后 `step_counter` 加到 17。[计数与同步条件](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2554-L2565) · [更新两个计数器](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core.py#L2535-L2537)

<figure id="dp-wave-counter"><a href="assets/dp-wave-counter.svg"><img src="assets/dp-wave-counter.svg" width="711" height="394" alt="同一条时间轴上，整组处于 Running 时 step_counter 逐步增加，current_wave 保持为 0。第 16 次前向后归约结果为 0，整组回到 Idle，step_counter 从 16 变为 0，current_wave 从 0 变为 1。"></a><figcaption><a download href="assets/dp-wave-counter.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

### API server 如何得知新的 wave 编号？

wave 0 结束时，DP rank 0 的 EngineCore 向 DP Coordinator 发送 `wave_complete = 0`。这里的 0 指刚结束的 wave。Coordinator 将编号更新为 1，并把新编号和整组的空闲状态发给 API server。[Coordinator 更新并发布编号](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/coordinator.py#L409-L444)

API server 分发请求时，会附上最近收到的 wave 编号。因此，图中发往 DP rank 0 的请求 2 携带的是 `current_wave = 1`。[接收编号并写入请求](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/core_client.py#L1587-L1615)

<figure id="dp-wave-complete"><a href="assets/dp-wave-complete.svg"><img src="assets/dp-wave-complete.svg" width="736" height="479" alt="DP rank 0 的 EngineCore 报告 wave 0 结束。DP Coordinator 把 wave 编号 1 和 Idle 状态发给 API server。随后 API server 将携带编号 1 的请求 2 发给 DP rank 0。"></a><figcaption><a download href="assets/dp-wave-complete.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

## 两个实例同时收到请求会怎样？

假设服务刚启动，DP 组的 wave 编号为 0。API server 把请求 1 分给 DP rank 0，把请求 2 分给 DP rank 1。**新请求到达不会改变 wave 编号。**

DP rank 0 先向 Coordinator 发送了 `start_wave = 0`。DP rank 1 是否也会上报，取决于它先处理哪条消息。

- **先处理 API server 发来的请求 2**。DP rank 1 从 Idle 转为 Running，也向 Coordinator 发送 `start_wave = 0`。
- **先处理 Coordinator 发来的唤醒通知**。DP rank 1 已经在运行，收到请求 2 后直接将它加入调度队列。

<figure id="dp-wave-order"><a href="assets/dp-wave-order.svg"><img src="assets/dp-wave-order.svg" width="664" height="694" alt="左侧的 DP rank 1 先处理请求 2，因此主动上报。右侧的 DP rank 1 已被 Coordinator 唤醒，接收请求 2 时无需上报。"></a><figcaption><a download href="assets/dp-wave-order.excalidraw">下载 Excalidraw 图稿</a></figcaption></figure>

**即使两个实例都上报，Coordinator 也只广播一次唤醒通知。** 它处理第一条 `start_wave = 0` 时就把状态更新为 Running。第二条消息的 wave 编号相同，Coordinator 已经唤醒过这一组实例，无需重复广播。[Coordinator 处理启动消息](https://github.com/vllm-project/vllm/blob/4ba787ec9959e566d3b587a796dff07673324da5/vllm/v1/engine/coordinator.py#L426-L440)
