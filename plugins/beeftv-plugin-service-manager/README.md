# 端口管理（beeftv-plugin-service-manager）

BeefTV 的端口管理工作台：把文本助手、多模态助手、ComfyUI、字幕/离线工具统一收在一处启停和改地址，同时内置 ComfyUI 多节点调度，并提供一个能放在画布里的「端口管理」节点——边看画布边管服务。

## 功能

- **服务卡总览**：文本助手、多模态助手、ComfyUI（可多个实例）、字幕生成工具、离线工具的 URL、端口、启停、自动拉起集中管理。
- **画布节点**：固定的 1200×780 画布框，内容按原生像素排版（字 13px 不缩放），画布放大缩小时整块一起缩放；内容多了在节点内滚动，滚轮不缩放画布；画布缩得很小时**双击节点**弹出全屏浮层（浏览器顶层 dialog，不受画布缩放影响）放大查看。
- **ComfyUI 集群调度**：内置 18090 调度器，按节点队列、延迟、权重和最大并发分配任务；多输出工作流按画布选中的输出节点回传，不把预览图一起塞回来。
- **多实例**：ComfyUI 01 / 02 / 03… 自动编号、自动分配空闲端口，新增实例复用现有引擎与模型，只建自己的 `input / output / temp / user / previews / logs`。
- **硬件概览**：CPU、内存、网络、各 GPU 显存与利用率，内存卡和显存卡带「清空驻留模型」。
- **云端与自定义**：优云 ACCKEY 实例读取、手动有卡/无卡启停、SSH Token 与 JupyterLab 地址；29 个自定义工作流适配（H3 / MiniMax 的 9 图 + 3 视频 + 3 音频、Qwen 1–X 图编辑、TTS / 音乐 / 音效、视频超分）。

## 安装

- 在 BeefTV 插件市场里安装本插件，或把插件目录放到 `<BeefTV 数据目录>\plugins\beeftv-plugin-service-manager`。
- 首次装好后**完整重启一次 BeefTV**，插件才会被识别并注册 `beeftv-service-manager://`。
- 管理进程监听 `127.0.0.1:18080`，ComfyUI 调度器监听 `127.0.0.1:18090`，都只监听本机。
- 详细的安装、配置、故障排查见 `安装与设置.md`。

## 说明

- 插件自带的管理器由 BeefTV 自带的 Node 启动，不额外依赖系统 Node。
- 本插件自带完整实现：ComfyUI 通道在 `provider.mjs`，工作流转换与画布适配在 `lib/`，管理进程与调度器在 `manager/`（18080 / 18090），只依赖 `node:sqlite` 与 `@beeftv/plugin-sdk`，**不依赖 `beeftv-plugin-comfyui`，也不需要它打底**。
- 本插件的 ComfyUI 通道 id 是 `comfyui-cluster`（指向 18090 调度器），与市场里的 `beeftv-plugin-comfyui`（id `comfyui`，直连 8188 单实例）不冲突，两个插件可以同时安装。
- 插件目录下会生成 `data/`（调度产物、上传素材）与 `manager/runtime.json` 等运行态文件，安装包本身不带这些。
- 随包发布的 `manager/config.json` 是空白默认配置，服务列表在你的机器上首次保存时生成。

## 许可

Apache-2.0，见 `LICENSE`；第三方组件与依赖见 `THIRD_PARTY_NOTICES.md`。
