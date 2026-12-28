# 思源卡片笔记

[![Validate plugin](https://github.com/caLye0414/dsh-siyuan-card-notes/actions/workflows/validate.yml/badge.svg?branch=main)](https://github.com/caLye0414/dsh-siyuan-card-notes/actions/workflows/validate.yml)

把 DSH 对话里得到的知识点，写成思源笔记里的卡片——在指定文档下新建子文档，也可以按明确确认追加或修订单个内容块、保存带来源证据的原文摘录，并撤销本插件最近一次写入。

> **发布状态**：**v0.1.0-2 是验收用预览版**（npm `next` 标签 + GitHub Prerelease），包含 A4/A6/A7/A8/A9/A10 增量开发，并修复与 DSH 0.4.0-rc.1 的兼容性；稳定版 `latest` 仍是 **v0.0.1**。请用精确版本 `@calye0414/dsh-siyuan-card-notes@0.1.0-2` 安装预览版；验收确认后再发布正式 `0.1.0`。

v0.1.0-2 需要 DSH `^0.4.0-rc.1` 与支持 `createDocByParent` 的思源笔记（已在 DSH 0.4.0-rc.1 与思源 3.9.1 验证）。此前的 v0.0.1 与 v0.1.0-1 只声明 DSH `^0.3.0-rc.5`，会被 DSH 0.4.0-rc.1 以版本不兼容拒绝加载；使用 DSH 0.4.x 请安装 v0.1.0-2，DSH 0.3.x 可继续使用 v0.1.0-1 或 v0.0.1。预览版的新功能还使用了思源 3.9.1 的文档标签/自定义属性、`getChildBlocks`、`appendBlock`、`updateBlock`、`deleteBlock`、`removeDocByID` 等接口。

npm：[`@calye0414/dsh-siyuan-card-notes`](https://www.npmjs.com/package/@calye0414/dsh-siyuan-card-notes) · GitHub：[caLye0414/dsh-siyuan-card-notes](https://github.com/caLye0414/dsh-siyuan-card-notes)

## 功能

- **默认存放区域**：在 DSH 的 **插件 → 思源卡片笔记 → 卡片存放设置** 中设置一次父文档，之后聊天里可以直接说“把这段记成卡片”。
- **聊天时指定区域**：也可以每次临时指定文档。比如：“把刚才关于 X 的结论整理成卡片，放到《读书笔记》下面。”
- **先查再写**：`siyuan_notes_list_areas` 按标题关键词查找目标文档，返回文档 ID、`hpath` 和所属笔记本；不确定准确标题时先查，再用返回的 ID 写入。
- **不覆盖、不重复**：同名子文档会被拒绝，不会新建第二篇，也不会修改原文档。父文档不明确时返回候选，不会猜一个位置写入。
- **A9 标题模板（0.1.0-2 预览）**：设置页新增「卡片标题模板」，默认 `{title}` 保持旧行为；支持 `{title}`、`{date}`、`{time}`、`{source}`、`{type}`，使用本机本地时间。只作用于新建卡片，不会重命名已有卡片；最终标题用于同名检查和返回值。
- **A8 来源证据（预览版）**：新建卡片可选结构化 `source`：类型（对话/网页/书籍/文件/其他）、标题、仅限 http/https 的 URL、原文摘录、位置与可选可靠 DSH 会话 ID。记录时间由插件生成，来源会以「来源」小节追加到正文末尾，原文摘录用引用块；未提供时不生成来源节。
- **A7 标签与属性（预览版）**：新建卡片可选思源原生标签与文档自定义属性，只能使用可配置词表内的字段和值；默认候选见下方「配置与数据」。标签最多 5 个、属性最多 8 个。保存后返回实际读回的已应用值；正文已创建但属性写入/核对失败时返回 `ok:false, created:true, partial:true`，不会整体报成功。
- **A10 摘录转卡片（预览版）**：`siyuan_notes_save_excerpt` 把逐字保留的 `excerpt` 渲染为引用块，把模型的理解/批注放在独立的「我的理解/批注」小节，再附「来源」小节；复用来源、词表、标题模板、默认区域与防重逻辑。每次调用只新建一张卡片，同题仍拒绝。
- **A4 追加与修订（预览版）**：`siyuan_notes_plan_update` 先列出候选块或生成修改预览，写明将修改的文档、块 ID、原文与改后内容；把 preview 给用户并取得明确确认后，才能用 `siyuan_notes_apply_update` 写入。支持在文档末尾追加（可带小标题），或只替换用户确认的单个直接子内容块。不按全文模糊搜索替换，不默认整篇覆盖，不自动重命名。
- **A6 撤销最近写入（预览版）**：`siyuan_notes_undo_last` 只在用户明确要求撤销时调用。新建卡片只删除刚创建的文档；追加只删除本次追加的块；修订恢复被替换前的原文。撤销前会核对当前内容、标题、位置与属性；目标已被改动、移动、删除或记录不完整时拒绝并说明原因，不误删新内容。成功撤销后再次调用会安全拒绝，不会继续撤销更早的操作。
- **连接自检**：设置页可以保存并检查连接，也可以只检查连接；`siyuan_notes_check` 向模型返回思源版本与默认区域解析结果。

插件向模型提供七个工具：

| 工具 | 作用 |
| --- | --- |
| `siyuan_notes_list_areas` | 查找可存放卡片的父文档；不带关键词时列出最近更新的文档。只读。 |
| `siyuan_notes_save_card` | 在目标文档下新建一张卡片（子文档）。`destination` 可传文档 ID、完整标题或 `hpath`；省略时用默认区域。预览版扩展：可选 `source`、`tags`、`properties`。 |
| `siyuan_notes_check` | 检查思源连接、版本与默认区域。只读。 |
| `siyuan_notes_save_excerpt`（预览版） | 新建一张结构化摘录卡片：原文引用 → 理解/批注 → 来源。 |
| `siyuan_notes_plan_update`（预览版） | 读取候选块或生成追加/修订预览，不写笔记。 |
| `siyuan_notes_apply_update`（预览版） | 仅执行经用户确认的、尚在有效期内的预览计划；返回被修改文档、块 ID、摘要与 `operation_id`。 |
| `siyuan_notes_undo_last`（预览版） | 仅在用户明确要求时撤销最近一次插件写入；任何改动冲突都会拒绝。 |

## 当前版本

| 项目 | 值 |
| --- | --- |
| 仓库版本（预览） | `0.1.0-2` |
| 预览发布标签 | `v0.1.0-2`（GitHub Prerelease） |
| 预览 npm 包 | `@calye0414/dsh-siyuan-card-notes@0.1.0-2`（dist-tag `next`） |
| 预览安装包 | `dsh-siyuan-card-notes-v0.1.0-2.zip` |
| 稳定公开版本 | `0.0.1`（npm dist-tag `latest`、GitHub Latest Release；仅兼容 DSH 0.3.x，不兼容 DSH 0.4.0-rc.1） |
| DSH 兼容范围 | `^0.4.0-rc.1`（0.4.x；DSH 0.3.x 请使用 `0.1.0-1` 或 `0.0.1`） |
| 已验证环境 | DSH 0.4.0-rc.1（Desktop）：插件加载、七个工具注册与调用、Client 设置卡片插槽；思源 3.9.1（含预览版新功能的真实临时文档验证） |
| 许可证 | MIT |

## 安装

DSH 插件是一个 bundle 目录，不是 `.app` 应用。安装包只包含运行文件与文档，不包含测试、脚本、本地配置或依赖缓存。

### 安装预览版 0.1.0-2（DSH 0.4.0-rc.1 请用这个版本）

DSH 客户端支持直接按 npm 包名安装。打开 **插件 → 添加插件**，输入精确版本：

```text
@calye0414/dsh-siyuan-card-notes@0.1.0-2
```

或使用 CLI：

```bash
dsh plugin --profile <profile> add @calye0414/dsh-siyuan-card-notes@0.1.0-2
```

预览版发布在 npm 的 `next` 标签（`npm publish --tag next`），不会改变 `latest`；因此直接只填包名拿到的仍是稳定版 `0.0.1`，试用预览版必须写完整 `@0.1.0-2` 版本号（或 `@next`）。npm 包与 GitHub `v0.1.0-2` Prerelease 使用同一份运行文件。

也可以从 [Releases](https://github.com/caLye0414/dsh-siyuan-card-notes/releases) 下载 `v0.1.0-2` 的附件（该 Release 标记为 prerelease），解压后选择 `dsh-siyuan-card-notes/` 目录。

### 安装稳定版 0.0.1（仅兼容 DSH 0.3.x）

```bash
dsh plugin --profile <profile> add @calye0414/dsh-siyuan-card-notes@0.0.1
```

也可以在 DSH 的 **插件 → 添加插件** 中输入 `@calye0414/dsh-siyuan-card-notes@0.0.1`。稳定版不包含 `0.1.0-2` 的新功能；需要新功能请安装上面的预览版，或等待正式 `0.1.0`。**注意**：`0.0.1` 的 `engines.dsh` 是 `^0.3.0-rc.5`，在 DSH 0.4.0-rc.1 上会被拒绝加载；使用 DSH 0.4.x 时不要安装此版本，请安装 `0.1.0-2`。

### 从 GitHub Release 安装稳定版

在 [Releases](https://github.com/caLye0414/dsh-siyuan-card-notes/releases) 页面打开 `v0.0.1`，下载该版本的全部附件。以 macOS 为例：

```bash
gh release download v0.0.1 \
  --repo caLye0414/dsh-siyuan-card-notes \
  --dir siyuan-card-notes-release

cd siyuan-card-notes-release
shasum -a 256 -c SHA256SUMS.txt   # Linux 使用 sha256sum -c
unzip dsh-siyuan-card-notes-v0.0.1.zip
```

然后打开 DSH 的 **插件** 页面 → **添加插件** → 选择解压得到的 `dsh-siyuan-card-notes/` 目录（含 `package.json` 的那一层）。

也可以从源码目录直接本地安装：在 DSH 插件页选择本仓库的目录，或用 `dsh plugin --profile <profile> add <本仓库绝对路径>`。预览版已发布到 npm 与 GitHub Release；也可以从源码目录直接安装当前工作区并在 DSH 插件页重新加载。发布新版本不会自动替换你 profile 中已安装的插件版本；请按上面的精确版本安装或更新。

## 使用

1. 安装并启用 **思源卡片笔记**。
2. 打开 **插件 → 思源卡片笔记**，在「卡片存放设置」中填写：
   - **默认存放区域**：父文档的完整标题（须唯一）、以 `/` 开头的 `hpath`，或完整文档 ID（思源中右键文档可复制 ID）。也可以留空，每次在聊天里指定。
   - **思源 API 地址**：默认 `http://127.0.0.1:6806`。
   - **API Token（可选）**：思源开启鉴权时填写。
   - **卡片标题模板（预览版）**：默认 `{title}`；可用 `{title}`、`{date}`、`{time}`、`{source}`、`{type}`。未知或格式错误的占位符会明确报错，不会悄悄替换。
3. 点 **保存并检查连接**。成功后页面会显示思源版本、默认区域和所属笔记本。
4. 回到对话里说，例如：

   > 把刚才关于卡片笔记组织方式的结论整理成一张卡片，放进《卡片笔记》。

   不特别说明区域时使用默认存放区域；也可以在话里临时指定其他文档。

5. **修改已有卡片（预览版）**：例如先说“把《卡片笔记/某卡片》的第二段改成……”。模型应先调用 `siyuan_notes_plan_update`：修订时必须先列出直接内容块候选，由用户选定块 ID；然后把规划出的预览（文档、块 ID、原文、改后内容）展示给用户。只有用户明确确认后，模型才可调用 `siyuan_notes_apply_update`；计划一次性使用、15 分钟过期，写入前还会重新核对文档/块是否仍与预览一致。
6. **撤销（预览版）**：只有在用户明确说“撤销刚才那张卡片/刚才的修改”时，模型才可调用 `siyuan_notes_undo_last`。成功撤销后再次调用会被拒绝，不会顺带撤销更早的写入。

更详细的使用、词表配置和边界说明见 [`docs/GUIDE.md`](docs/GUIDE.md)。

## 配置与数据

- 设置保存在本机 DSH 主目录的 `siyuan-card-notes/config.json`（若设置了 `DSH_HOME`，位于其下）。目录与文件权限收紧为仅当前用户可访问。
- 新配置项均有默认值，旧配置文件无需迁移即可载入：`titleTemplate` 默认 `"{title}"`；`vocabulary` 默认包含标签（摘录、想法、问题、行动、收件箱、待整理、已沉淀）与属性字段（类型 `type`、状态 `status`、来源类型 `source-type`、记录日期 `recorded-date`、下次回顾 `next-review`）。词表可在 `config.json` 中修改，或在设置路由 `config/save` 传入 `vocabulary`；修改后在 DSH 中重新载入插件生效。
- 属性 `key` 只能是小写字母、数字和连字符，且不能以 `sy-` 开头；写入思源时一律加 `custom-` 前缀（例如 `custom-type`、`custom-recorded-date`），不会写入任意系统保留属性。来源类型字段 `source-type` 与记录日期字段 `recorded-date` 在提供 `source` 时自动补齐（调用方显式指定时以调用方为准）；摘录卡片默认类型为「摘录」（若词表仍有该选项）。
- 撤销日志保存在同一目录的 `siyuan-card-notes/operations.json`，同样只允许当前用户访问；最多保留最近 50 条插件写入记录。日志可能包含旧正文，用于恢复，不会上传到其他服务。
- API Token 只保存在本机配置文件中；设置页不会回显 Token，留空表示保持不变，可输入新值替换或点「清除已保存的 Token」。
- 设置页使用插件自己的 DSH 所有者路由，仅本机 DSH 所有者可访问。
- 更详细的使用与排错说明见 [`docs/GUIDE.md`](docs/GUIDE.md)。

## 兼容性

- **DSH**：`^0.4.0-rc.1`（`package.json` 的 `engines.dsh`）。v0.1.0-2 已在 DSH 0.4.0-rc.1 桌面版中实际安装并验证：插件行 `active`、七个 `siyuan_notes_*` 工具注册、`plugins.bundle.config` Client 设置卡片插槽激活，以及真实思源 3.9.1 的只读工具调用（`siyuan_notes_check`、`siyuan_notes_list_areas`）；设置页表单沿用原有实现，保存/清除 Token 等写操作由单元测试覆盖。此前 v0.0.1 与 v0.1.0-1 声明 `^0.3.0-rc.5`，按 SemVer（DSH 使用 `includePrerelease: true`）不包含 `0.4.0-rc.1`，因此会被 DSH 在加载前以 `incompatible-version` 拒绝；这是清单兼容范围过旧，不是思源内核的问题。已核对 DSH 0.4.0-alpha.1 / alpha.2 / alpha.3 升级指南，没有涉及本插件使用的 `ctx.tools.register`、`ctx.webServer.register`、`plugins.bundle.config` 插槽、locale 或 Client ModuleLoader 的破坏性变更；因此本次只更新兼容范围与文档，不修改插件业务逻辑。预览版 `0.1.0-2` 功能/接口层已通过 149 项单元测试（假思源/临时目录）与真实思源 3.9.1 临时文档验证。
- **思源笔记**：旧创建流程需要 `/api/filetree/createDocByParent`，已在思源 3.9.1 上验证。预览版新功能额外依赖 3.9.1 实测可用的 `/api/attr/setBlockAttrs`、`/api/attr/getBlockAttrs`、`/api/block/getBlockInfo`、`/api/filetree/getHPathByID`、`/api/block/getChildBlocks`、`/api/block/appendBlock`、`/api/block/updateBlock`、`/api/block/deleteBlock`、`/api/filetree/removeDocByID`；更旧版本可能不支持，未做兼容性保证。
- **运行环境**：宿主端与浏览器端均为纯 ES Module，无第三方运行时依赖、无构建步骤。开发、脚本与 GitHub Actions 使用 Node.js 20+。
- **边界**：创建的是思源文档树里的子文档，不是数据库条目，也不会把卡片加入数据库或绑定主键。A4 只支持在文档末尾追加，或替换顶层直接子内容块；不整篇覆盖、不按全文模糊搜索、不移动块、不改标题/标签/属性。A6 仅撤销本插件写入的最近一次操作，不处理思源自身的历史回滚；标签/属性变更不支持单独撤销（删除新建整篇卡片时会连同该卡片一起移除）。A10 只负责把结构化摘录写成卡片，不抓取网页、不解析 EPUB/PDF，也不自动记录整段聊天或隐藏上下文。

## 安全与隐私

- 旧 `siyuan_notes_save_card` 仍只新建；`siyuan_notes_save_excerpt` 也只新建。`siyuan_notes_plan_update` 只读；`siyuan_notes_apply_update` 只能执行已生成的一次性预览计划并需 `confirmed:true`；`siyuan_notes_undo_last` 只在明确要求撤销时调用。所有工具都要求先看返回的 `ok`，失败或部分成功不得说成完整成功。
- A4 的确认是两阶段工具协议：插件强制先生成预览、计划绑定当时目标状态、写入前复核，且一次性消费；模型仍须把 preview 展示给用户并等待明确确认，不能代替用户确认。标题相同或文档标题有歧义时不会猜。
- A6 在撤销前检查文档存在、标题/位置/内容块、追加块及属性、子文档等是否与写入后一致；不一致即拒绝。追加块若被用户编辑、删除或改属性，不会删除任何块；如果撤销追加的过程中只删除了一部分就出错，会如实返回 `undo_partial` 并记录已删块，之后只继续处理剩余的本插件块。
- 标签与属性在写入前按词表校验类型、数量、长度、值域，日期字段要求有效的 `YYYY-MM-DD`。来源 URL 仅接受 `http`/`https`，不自动生成 DSH 跳转链接；`session_id` 仅保存调用方提供的可靠值。
- 卡片正文只会发送到你配置的思源 API 地址，不发送到其他服务，也没有遥测。
- 设置读取接口只返回 `hasToken`，不会回传 API Token；错误信息不包含 Token。
- 仓库与发布包不包含本机配置、API Token、撤销日志或私有数据。设置文件与日志属于用户本机数据，不随插件打包。

## 开发与测试

```bash
node scripts/validate.mjs                          # 清单、文档、语法与发布规范校验
node --test tests/*.test.mjs                       # 149 项单元测试（假思源/临时目录）
node scripts/build-release.mjs --out dist/local-check  # 构建与 CI 同结构的本地预览（仅改版本并验收后再执行）
```

本机 `node` 不在 PATH 时，可使用 `~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node`。

`tests/` 使用假思源客户端、临时目录和本机临时 HTTP server，不会接触真实思源或用户配置。旧 94 项回归覆盖保留：其中 12 项（配置 5、设置路由 5、工具清单 1、入口注册 1）只更新了因公开契约扩展而变化的精确形状断言（工具从 3 个增至 7 个、`save_card` 新增三个可选参数、配置/摘要新增默认项与字段），其余 82 项未改；新增 55 项覆盖标题模板、词表与来源、摘录、追加/修订两阶段与冲突、撤销日志与安全拒绝等。

2026-12-28 另对真实思源 3.9.1 做了临时文档验证并清理：在默认区域《卡片笔记》下创建临时卡片/摘录，核对 `tags` 与 `custom-*` 读回（思源会自动附带 `custom-sy-tag-created` 等系统属性）、来源与摘录结构、同题拒绝；验证候选块定位、修订写入与恢复原文、带日期小标题追加并只删除追加块、撤销新建文档、模板最终标题；最后删除剩余 2 篇临时文档并确认残留 0 篇。未改动已有笔记正文，真实 Token 未打印或写入仓库。

2026-12-28 晚针对 DSH 0.4.0-rc.1 的兼容修复验证：将本仓库 v0.1.0-2 安装到 DSH Desktop profile 后，插件管理器报告插件行 `include:dsh-siyuan-card-notes` 为 `enabled: true, fiberPhase: active`；`Tool.listTools` 列出全部七个 `siyuan_notes_*` 工具；Client `plugins.bundle.config` 插槽出现占用项 `siyuan-card-notes`（key `@calye0414/dsh-siyuan-card-notes`，`active: true`）。通过真实 DSH 代理调用只读的 `siyuan_notes_check` 与 `siyuan_notes_list_areas` 均返回 `ok: true`，连接思源 3.9.1。未在本次验证中创建、修改或删除任何思源笔记，也未输出 Token。

源码结构：`index.js`（Host 工具与设置路由）、`client.js`（DSH 设置卡片）、`lib/card-options.js`（模板/词表/来源/摘录策略）、`lib/config-store.js`（配置）、`lib/operation-journal.js`（撤销日志）、`lib/siyuan-client.js`（思源 HTTP 客户端）、`lib/siyuan-notes.js`（卡片业务与七个工具）、`lib/settings-routes.js`（设置路由）、`locale/`（插件元数据）、`docs/`（使用说明）。

## 发布新版本

版本号遵循 SemVer，每个 `vX.Y.Z` 或 `vX.Y.Z-N` 标签由 GitHub Actions 生成不可覆盖的 Release 附件：bundle ZIP、README/CHANGELOG/LICENSE 快照、RELEASE_NOTES、`release-manifest.json` 与 `SHA256SUMS.txt`。带预发布后缀的标签（如 `v0.1.0-1`、`v0.1.0-2`）会发布为 GitHub Prerelease；正式标签发布为 Latest Release。npm 预览版用 `npm publish --access public --tag next`，正式版用 `--tag latest`。发布前更新 `package.json`、README 与 CHANGELOG，并确保 README 引用当前版本；`v0.0.1`、`v0.1.0-1`、`v0.1.0-2` 等已公开标签与 npm 版本均不可覆盖或复用。

## 许可证

[MIT License](LICENSE) © 2026 caLye0414
