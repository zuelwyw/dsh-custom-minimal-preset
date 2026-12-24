# 定制极简模式（minimal-custom）

给 DSH 增加一个可选的 Agent 预设“定制极简模式”。它保留官方极简模式的提示词、持久 shell 和 `read_image`，同时把模型可见的工具限制在一份固定白名单内。

## 它和内置极简模式的区别

内置极简模式只改变提示词，并没有筛选工具：所有宿主插件注册到全局的工具仍会沿作用域链被 Agent 继承，所以只切换预设并不能减少工具数量。

定制极简模式在每个 Agent 自己的作用域里施加白名单限制。只有同时满足两个条件的工具会出现：

1. 名字在本预设的固定白名单里；
2. 对应的工具此刻确实已经注册、可用。

白名单以外的一切继承工具都会被屏蔽，包括宿主插件以后新增的工具。白名单内的工具会随注册情况自动出现或消失；白名单本身不会自动变化。

后续要纳入新工具时，必须手动修改 `cordis.patch.yml` 中 `tool-allowlist.config.allowTools` 列表。

## 白名单中的工具

预设自带：`bash`、`read_image`（Windows 上为 `pwsh`、`read_image`）、`web_search`、`web_fetch`、`get_goal`、`create_goal`、`update_goal`、`exit_plan_mode`。

宿主工具：`agy_tool`、`agy_image`、`codex_image_generate`、`codex_subscription_preferences`、`session_search`、`session_trace`、`session_event_search`、`session_event_read`、`session_event_trace`、`clarify_ask`、`clarify_brief`、`create_skill`、`enter_worktree`、`exit_worktree`、`remote_list_hosts`、`sidebar_open`。

斜杠命令：`/compact`、`/goal`、`/plan`（`/goal` 与 `/plan` 由本预设内置的 `command-goal`、`plan-mode` 提供）。

其余宿主工具（浏览器、Config 管理、Omarchy、ChatGPT 连接器、专家工具等）全部不在模型请求中出现。

## 使用

安装后，在新建会话的预设选择器里选择“定制极简模式”。该预设不会自动成为默认值，也不会改变已有会话。

## 实现要点

- 白名单限制施加在 `agent.ctx`，而不是预设作用域；在预设作用域限制会连带隐藏预设自己的工具。
- 在 Agent 创建、工具注册变化、预设切换时重新计算可用白名单。
- 白名单提供者暂时不可用时只忽略该工具，不报错；限制无法施加时采用失败关闭策略，优先保留旧限制或退到空白名单。
- `tools.restrict` 不会屏蔽直接注册在 Agent 自身作用域里的工具；当前 profile 中需通过实际会话的工具列表核对这一点。
- 白名单按 Agent 继承到的工具名计算（含 preset 作用域里注册的 `web_*`、goal、plan 工具），不能只看无作用域的全局视图，否则 preset 自带的工具会被误过滤。
- 提示词由本插件按段名过滤：保留 persona 和 `tool:web_search`、`tool:web_fetch`、`tool:session-query`、`tool:goal`、`plan:policy`、`plan:status`、`dsh-clarify:protocol`；runtime context 由 persona 的 `includeRuntimeContext: false` 处理（保留 required 上下文）。这替代了 `persona.complete` 的“只剩 persona”行为，使 goal/plan 指导段仍能生效。

## License

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

Licensed under [MITNC-1.0](LICENSE).
