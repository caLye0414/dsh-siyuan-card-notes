# 更新日志

本文件记录插件的所有公开版本。版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0-2] - 2026-12-28

### 修复

- **修复与 DSH 0.4.0-rc.1 的兼容性**：将 `package.json` 的 `engines.dsh` 从 `^0.3.0-rc.5` 更新为 `^0.4.0-rc.1`。旧范围按 SemVer 只覆盖 DSH 0.3.x，DSH 0.4.0-rc.1 启动时会以 `incompatible-version` 拒绝加载本插件；这不是思源内核或插件业务逻辑不兼容。DSH 0.3.x 用户请继续使用 `0.1.0-1` 或 `0.0.1`。
- 核对 DSH 0.4 升级指南（`v0.4.0-alpha.1`、`v0.4.0-alpha.2`、`v0.4.0-alpha.3`）：没有涉及本插件使用的工具注册、`webServer` 路由、`plugins.bundle.config` 插槽、locale 或 Client ModuleLoader 的破坏性变更；本次不修改插件功能逻辑。
- 发布校验参考 DSH 版本更新为 `0.4.0-rc.1`；同步 README、使用指南、单元测试中的兼容声明。旧版本 `v0.0.1` 与 `v0.1.0-1` 的标签、Release 与 npm 版本保持不可变。

### 验证

- 149 项 Node.js 单元测试通过（假思源、临时目录与临时 HTTP server）。
- 在 DSH 0.4.0-rc.1 桌面版中实际安装本仓库 `0.1.0-2`：插件管理器报告 `include:dsh-siyuan-card-notes` 为 `enabled: true, fiberPhase: active`；`Tool.listTools` 列出全部七个 `siyuan_notes_*` 工具；Client `plugins.bundle.config` 插槽出现占用项 `siyuan-card-notes`（`active: true`）。
- 通过真实 DSH 工具调用验证：`siyuan_notes_check` 返回 `ok: true, connected: true, version: "3.9.1"`（默认区域《卡片笔记》解析成功）；`siyuan_notes_list_areas`（`limit: 3`）返回 `ok: true` 及默认区域与候选文档。本次验证未创建、修改或删除任何思源笔记，未输出 Token。
- 尚未做：未在 DSH 界面中人工点选设置页表单的保存/清除 Token；该组操作沿用原有实现并由单元测试覆盖。

## [0.1.0-1] - 2026-12-28

本次为向后兼容的增量开发，先以**预览版 `0.1.0-1`** 发布供验收：npm 使用 `next` 标签，GitHub 发布 `v0.1.0-1` Prerelease；稳定版 `latest`/Latest Release 仍保持 `0.0.1`。验收确认后再发布正式版 `0.1.0`（npm `latest` + GitHub Latest Release）。

### 新增

- **A4 追加或修订已有卡片**：新增 `siyuan_notes_plan_update`（只读：列直接内容块候选 / 生成 preview 与一次性 `plan_id`）和 `siyuan_notes_apply_update`（必须 `confirmed:true`，写入前复核目标未改动）。支持带可选小标题的末尾追加，或替换用户确认的单个顶层直接内容块；不按全文搜索替换、不整篇覆盖、不改标题/标签/属性，不自动重命名。返回被修改文档、块 ID、变更摘要与 `operation_id`。
- **A6 撤销最近一次写入**：新增 `siyuan_notes_undo_last`。持久化保存成功写入的创建/追加/修订及撤销所需旧状态/新增块 ID；新建只删除刚创建文档，追加只删除本次追加块，修订只恢复旧原文；撤销前核对内容、标题、位置、属性、子文档等，发现用户改动、缺失、重命名/移动、已撤销或不完整快照即安全拒绝。新增本机日志 `operations.json`（目录 `0700`、文件 `0600`，最多 50 条）；写入已发生但日志失败/属性失败如实区分部分成功。
- **A7 自动标签与属性**：`save_card` 与 `save_excerpt` 支持可选 `tags`、`properties`，写入思源原生文档 `tags` 与 `custom-*` 自定义属性；词表可配置（默认标签：摘录、想法、问题、行动、收件箱、待整理、已沉淀；默认字段：类型 `type`、状态 `status`、来源类型 `source-type`、记录日期 `recorded-date`、下次回顾 `next-review`）。只允许词表/配置中的字段和值，限制 5 个标签/8 个属性及标签、值长度，写入前校验；拒绝任意系统保留属性。保存后读回实际应用的标签/属性；正文已创建但属性写入/读回失败返回 `ok:false, created:true, partial:true`。标签属性变更不支持单独撤销。
- **A8 来源证据**：`save_card` / `save_excerpt` 支持可选 `source`（类型：对话/网页/书籍/文件/其他；标题；仅 http/https URL；原文摘录；位置；可选可靠 DSH 会话 ID）。记录时间由插件用本机本地时间生成，不接收手填时间；来源作为「来源」小节追加到正文末尾，原文摘录用引用块，不编造 DSH 跳转链接；未提供时不生成来源节。`source-type`、`recorded-date` 在词表存在时自动补齐（显式值优先）。
- **A9 命名规则**：新增可配置标题模板（默认 `{title}` 保持旧行为），支持 `{title}`、`{date}`、`{time}`、`{source}`、`{type}`，本机本地时间且测试可注入；未知/错误占位符在保存设置或创建时明确报错；最终标题 trim、非空、≤512 字符、无控制字符，用于同名检查、创建和返回。设置页新增「卡片标题模板」输入与说明；模板仅用于新建，不重命名已有卡片。
- **A10 摘录转卡片**：新增 `siyuan_notes_save_excerpt`，把原文 `excerpt` 逐字渲染为引用块，可选 `annotation` 理解/批注放入独立「我的理解/批注」小节，再附同一来源结构；默认类型摘录；复用防重、标题模板、来源、词表与默认区域逻辑，每次只新建一张卡片。只做结构化摘录→卡片，不抓取网页/解析 EPUB/PDF。

### 工具与配置变化

- 工具从 3 个增至 7 个：保留 `siyuan_notes_list_areas`、`siyuan_notes_save_card`、`siyuan_notes_check` 名称与旧参数/默认行为，`save_card` 新增可选 `tags`、`properties`、`source`；新增 `siyuan_notes_save_excerpt`、`siyuan_notes_plan_update`、`siyuan_notes_apply_update`、`siyuan_notes_undo_last`。
- `config.json` 新增有默认值的 `titleTemplate` 与 `vocabulary`；旧配置文件无需迁移即可加载。设置路由 `config/save` 可保存它们，`config/get` 的摘要新增对应字段。
- 新增内部模块 `lib/card-options.js`（模板/词表/来源/摘录策略）、`lib/notes-error.js`、`lib/operation-journal.js`（撤销日志）；扩展思源客户端、业务层、配置存储、设置路由与 Host 入口。仍为纯 JS/ESM、Node 内置模块，无新增运行时依赖；设置页继续只用主题 token 与现有 slot。

### 验证

- 149 项 Node.js 单元测试通过（旧 94 项回归全覆盖：其中 12 项只更新因公开契约扩展而变化的精确形状断言——配置 5、设置路由 5、工具清单 1、入口注册 1，其余 82 项未改；新增 55 项，使用假思源与临时目录）。
- `node scripts/validate.mjs` 通过（v0.1.0-1 清单/文档/语法/发布规范）。
- 2026-12-28 在真实思源 3.9.1 上以临时文档验证并通过：原生标签/文档自定义属性读回（含思源自动维护的 `custom-sy-tag-created`）、来源与摘录结构、模板最终标题、同名拒绝、候选块→修订 preview→写入→恢复原文、带日期小标题追加→只删除追加块、撤销新建；验证后清理剩余 2 篇临时文档并确认残留 0 篇，未改动已有笔记正文，未输出 Token。
- 尚未做：在 DSH 桌面界面中安装/重新加载 `0.1.0-1` 并目视验收新设置输入框与工具展示；正式版 `0.1.0` 待验收确认后发布。

### 待确认取舍

- 默认标签/属性词表与属性键命名（`source-type`/`recorded-date`/`next-review`，思源不允许下划线）是否采用，或改为其他词表。
- A4 的模型侧确认协议（preview + 一次性 `plan_id` + `confirmed:true`）是否满足预期；是否还需要接入 DSH 的工具审批 UI 级确认。
- 撤销日志位置 `siyuan-card-notes/operations.json` 与最多保留 50 条是否合适；是否需要在界面上暴露日志/清空入口。
- 默认标题模板仍为 `{title}`，是否发布正式 `0.1.0` 时改为如 `{date} · {type} · {title}`。
- 是否将「最近一次」扩展为可连续撤销更早未撤销记录（当前按需求重复撤销安全拒绝，未提供跳步撤销）。

## [0.0.1] - 2026-12-26

### 新增

- 首个公开版本：把 DSH 对话里得到的知识点保存为思源笔记的子文档卡片。
- 新增三个模型工具：`siyuan_notes_list_areas`、`siyuan_notes_save_card`、`siyuan_notes_check`。
- 新增插件页「卡片存放设置」：设置默认存放区域、思源 API 地址与可选 API Token；支持「保存并检查连接」「检查连接」与清除已保存的 Token。
- 支持聊天时临时指定目标文档：`destination` 可传文档 ID、完整标题或 `hpath`，未指定时使用默认区域。
- 使用思源 `createDocByParent` 与名称条件创建子文档；目标文档下已有同名子文档时拒绝创建，不覆盖也不重复。
- 目标标题不明确或对应多个文档时返回候选文档，不猜测写入位置；对关闭的笔记本给出明确错误。
- 设置页错误拆分保存失败与连接检查失败；默认区域无效时显示面向用户的提示与候选文档。
- 设置以仅当前用户可读的本机 JSON 文件保存；Token 只写不回显。

### 发布

- 同步发布 npm 包：`@calye0414/dsh-siyuan-card-notes@0.0.1`，可在 DSH 插件页按包名安装。

### 验证

- 94 项 Node.js 单元测试通过（假思源、临时目录与临时 HTTP server）。
- 在 DSH 0.3.0-rc.5 桌面版安装，通过设置页保存默认区域《卡片笔记》并确认「连接成功」；模型可正常调用只读工具。
- 在思源 3.9.1 真实接口上验证默认区域与显式目的地的子文档创建、即时同名拒绝、无效区域提示与清理；验证用临时卡片均已删除。

### 已知限制

- 需要思源提供 `/api/filetree/createDocByParent`；更旧的思源版本可能不支持。
- 只创建思源文档树里的子文档，不操作思源数据库、不绑定主键，也不编辑、移动或删除已有文档。
- 浅色主题、窄屏与真实并发写入时序未单独验证。
