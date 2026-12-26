# 思源卡片笔记

[![Validate plugin](https://github.com/caLye0414/dsh-siyuan-card-notes/actions/workflows/validate.yml/badge.svg?branch=main)](https://github.com/caLye0414/dsh-siyuan-card-notes/actions/workflows/validate.yml)

把 DSH 对话里得到的知识点，写成思源笔记里的一张卡片——在指定文档下新建子文档。

当前公开版本：**v0.0.1**。需要 DSH `^0.3.0-rc.5` 与支持 `createDocByParent` 的思源笔记（已在思源 3.9.1 验证）。

npm：[`@calye0414/dsh-siyuan-card-notes`](https://www.npmjs.com/package/@calye0414/dsh-siyuan-card-notes) · GitHub：[caLye0414/dsh-siyuan-card-notes](https://github.com/caLye0414/dsh-siyuan-card-notes)

## 功能

- **默认存放区域**：在 DSH 的 **插件 → 思源卡片笔记 → 卡片存放设置** 中设置一次父文档，之后聊天里可以直接说“把这段记成卡片”。
- **聊天时指定区域**：也可以每次临时指定文档。比如：“把刚才关于 X 的结论整理成卡片，放到《读书笔记》下面。”
- **先查再写**：`siyuan_notes_list_areas` 按标题关键词查找目标文档，返回文档 ID、`hpath` 和所属笔记本；不确定准确标题时先查，再用返回的 ID 写入。
- **不覆盖、不重复**：同名子文档会被拒绝，不会新建第二篇，也不会修改原文档。父文档不明确时返回候选，不会猜一个位置写入。
- **连接自检**：设置页可以保存并检查连接，也可以只检查连接；`siyuan_notes_check` 向模型返回思源版本与默认区域解析结果。

插件向模型提供三个工具：

| 工具 | 作用 |
| --- | --- |
| `siyuan_notes_list_areas` | 查找可存放卡片的父文档；不带关键词时列出最近更新的文档。只读。 |
| `siyuan_notes_save_card` | 在目标文档下新建一张卡片（子文档）。`destination` 可传文档 ID、完整标题或 `hpath`；省略时用默认区域。 |
| `siyuan_notes_check` | 检查思源连接、版本与默认区域。只读。 |

## 当前版本

| 项目 | 值 |
| --- | --- |
| 版本 | `0.0.1` |
| 发布标签 | `v0.0.1` |
| npm 包 | `@calye0414/dsh-siyuan-card-notes@0.0.1` |
| 安装包 | `dsh-siyuan-card-notes-v0.0.1.zip` |
| DSH 兼容范围 | `^0.3.0-rc.5` |
| 已验证环境 | DSH 0.3.0-rc.5（Desktop）、思源 3.9.1 |
| 许可证 | MIT |

## 安装

DSH 插件是一个 bundle 目录，不是 `.app` 应用。安装包只包含运行文件与文档，不包含测试、脚本、本地配置或依赖缓存。

### 从 npm 安装

```bash
dsh plugin --profile <profile> add @calye0414/dsh-siyuan-card-notes@0.0.1
```

也可以在 DSH 的 **插件 → 添加插件** 中输入包名 `@calye0414/dsh-siyuan-card-notes@0.0.1`。npm 包与 `v0.0.1` GitHub Release 使用同一份运行文件。

### 从 GitHub Release 安装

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

也可以从源码目录直接本地安装：在 DSH 插件页选择本仓库的目录，或用 `dsh plugin --profile <profile> add <本仓库绝对路径>`。

## 使用

1. 安装并启用 **思源卡片笔记**。
2. 打开 **插件 → 思源卡片笔记**，在「卡片存放设置」中填写：
   - **默认存放区域**：父文档的完整标题（须唯一）、以 `/` 开头的 `hpath`，或完整文档 ID（思源中右键文档可复制 ID）。也可以留空，每次在聊天里指定。
   - **思源 API 地址**：默认 `http://127.0.0.1:6806`。
   - **API Token（可选）**：思源开启鉴权时填写。
3. 点 **保存并检查连接**。成功后页面会显示思源版本、默认区域和所属笔记本。
4. 回到对话里说，例如：

   > 把刚才关于卡片笔记组织方式的结论整理成一张卡片，放进《卡片笔记》。

   不特别说明区域时使用默认存放区域；也可以在话里临时指定其他文档。

## 配置与数据

- 设置保存在本机 DSH 主目录的 `siyuan-card-notes/config.json`（若设置了 `DSH_HOME`，位于其下）。目录与文件权限收紧为仅当前用户可访问。
- API Token 只保存在该本机文件中；设置页不会回显 Token，留空表示保持不变，可输入新值替换或点「清除已保存的 Token」。
- 设置页使用插件自己的 DSH 所有者路由，仅本机 DSH 所有者可访问。
- 更详细的使用与排错说明见 `docs/GUIDE.md`。

## 兼容性

- **DSH**：`^0.3.0-rc.5`（`package.json` 的 `engines.dsh`）。已在 DSH 0.3.0-rc.5 桌面版安装，验证了设置页、只读工具调用与真实子文档创建流程。
- **思源笔记**：需要 `/api/filetree/createDocByParent` 接口；已在思源 3.9.1 上验证创建子文档、默认/指定区域、同名拒绝与清理。更旧的思源可能没有该接口。
- **运行环境**：宿主端与浏览器端均为纯 ES Module，无第三方运行时依赖、无构建步骤。开发、脚本与 GitHub Actions 使用 Node.js 20+。
- **边界**：创建的是思源文档树里的子文档，不是数据库条目，也不会把卡片加入数据库或绑定主键；不提供编辑、移动或删除已有文档的工具。

## 安全与隐私

- 只在你明确要求保存卡片时调用写工具；工具说明要求先看返回的 `ok`，失败不得声称已保存。
- 不会修改、移动或删除已有笔记。同名子文档会被拒绝；返回的 `existing` 只含文档 ID、标题、hpath 与笔记本信息。
- 卡片正文只会发送到你配置的思源 API 地址，不发送到其他服务，也没有遥测。
- 设置读取接口只返回 `hasToken`，不会回传 API Token；错误信息不包含 Token。
- 仓库与发布包不包含本机配置、API Token 或私有数据。设置文件属于用户本机数据，不随插件打包。

## 开发与测试

```bash
node scripts/validate.mjs                          # 清单、文档、语法与发布规范校验
node --test tests/*.test.mjs                       # 94 项单元测试（假思源/临时目录）
node scripts/build-release.mjs --out dist/local-check  # 构建与 CI 同结构的本地预览
```

`tests/` 使用假思源客户端、临时目录和本机临时 HTTP server，不会接触真实思源或用户配置。测试覆盖目标解析、默认/指定目的地、即时防重、配置持久化与权限、设置路由的 owner/header 检查，以及包清单与语法。

源码结构：`index.js`（Host 工具与设置路由）、`client.js`（DSH 设置卡片）、`lib/`（思源客户端、业务逻辑、配置与设置路由）、`locale/`（插件元数据）、`docs/`（使用说明）。

## 发布新版本

版本号遵循 SemVer，每个 `vX.Y.Z` 标签由 GitHub Actions 生成不可覆盖的 Release 附件：bundle ZIP、README/CHANGELOG/LICENSE 快照、RELEASE_NOTES、`release-manifest.json` 与 `SHA256SUMS.txt`。发布前更新 `package.json`、README 与 CHANGELOG，并确保 README 引用新版本；`v0.0.1` 之后请勿移动或复用已公开标签。

## 许可证

[MIT License](LICENSE) © 2026 caLye0414
