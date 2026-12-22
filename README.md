# DSH Plugins

这里收录 DeepSeek Harness（DSH）的扩展插件。目前包含：

| 插件 | 简介 | 文档 |
|---|---|---|
| **dsh-file-to-chat** | 在 DSH Web 文件树中将文件、文件夹或文本预览选中行引用插入当前对话草稿；不自动发送，也不读取或上传文件内容。 | [插件 README](dsh-file-to-chat/README.md) · [English](dsh-file-to-chat/README.en.md) |
| **dsh-file-write** | 在右侧预览编辑并保存 Markdown 等文本文件；在文件树右键创建、重命名文件及目录，或移入系统废纸篓，支持版本冲突防护。 | [插件 README](dsh-file-write/README.md) · [English](dsh-file-write/README.en.md) |
| **dsh-markdown** | 为 Markdown 预览添加可折叠目录，自动扫描标题，点击目录项可滚动到对应标题，并记住目录显示状态。 | [README](dsh-markdown/README.md) |
| **dsh-task-notify** | 在 DSH 会话的一轮任务结束时弹出系统通知并显示会话标题；系统通知不可用时回退为窗口右下角的应用内提醒。点击提醒可打开对应会话，不读取会话消息。 | [插件 README](dsh-task-notify/README.md) |

## 使用案例：将目录加入对话

在 DSH Web 的文件树中右键目标目录，选择“插入路径到对话框”，插件会把目录路径插入当前对话草稿。图中将 `mdview` 目录加入草稿后，可继续补充问题，再自行发送给 AI。

![dsh-file-to-chat 将目录路径加入对话草稿的示例](file-to-chat-case.png)

## 使用案例：Markdown 预览目录

打开 Markdown 文件预览，点击右上角“目录”，即可在右侧查看当前文档的标题列表；点击标题可跳转到对应位置。

![dsh-markdown 在 Markdown 预览右侧显示可折叠目录的示例](markdown-case.jpg)

## 使用案例：文件树右键管理文件

在文件树中右键文件夹，`dsh-file-write` 会提供“新建文件”“新建文件夹”“重命名”和“移到废纸篓”操作。截图还显示了同时安装 `dsh-file-to-chat` 时的“插入路径到对话框”选项；移到废纸篓前会再次确认。

![dsh-file-write 在文件夹右键菜单中提供新建文件、新建文件夹和移到废纸篓操作的示例](file-write-case.jpg)

## 安装

这些插件都要求 DeepSeek Harness 桌面版 `0.3.0-rc.3` 或更新的 0.3.x。在 **插件** 页面点击 **添加插件** 选择对应的插件目录，或让代理调用 `plugin_manager` 的 `install_bundle`。各插件的使用、限制与卸载说明见对应 README。

## English

This repository contains extensions for DeepSeek Harness (DSH).

| Plugin | Description | Documentation |
|---|---|---|
| **dsh-file-to-chat** | Insert a file, directory, or selected text-preview lines into the current DSH Web conversation draft. It does not send messages automatically or read and upload file contents. | [README](dsh-file-to-chat/README.en.md) |
| **dsh-file-write** | Edit and save Markdown and other text files in the right-hand preview. Create and rename files or directories, or move them to the system Trash from the file tree, with version-conflict protection. | [README](dsh-file-write/README.en.md) |
| **dsh-markdown** | Adds a persistent, collapsible table of contents to Markdown previews. It scans headings, scrolls to the selected heading, and remembers the TOC visibility state. | [README](dsh-markdown/README.md) |
| **dsh-task-notify** | Shows a system notification with the session title when a DSH session finishes a turn, falling back to an in-app notice in the bottom-right corner when system notifications are unavailable. Clicking the notice opens that session; it does not read session messages. | [README](dsh-task-notify/README.md) |

## Installation

See each plugin's README for installation, usage, limitations, and uninstall instructions.
