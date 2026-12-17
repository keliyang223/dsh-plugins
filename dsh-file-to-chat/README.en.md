# DSH File to Chat: Add File and Selected-Line References to a Conversation

[简体中文](README.md) · English

**DSH File to Chat** is a browser-side plugin for DeepSeek Harness (DSH) Web. It inserts references to local files, folders, or selected line ranges from text-file previews into the current conversation draft. The AI can then use the Harness file tools to inspect the referenced context when the user sends a prompt.

> **Privacy and behavior:** The plugin inserts reference text only and does not submit messages or upload file contents. For Markdown previews, it reads the opened file in the background into browser memory to map rendered blocks to source lines; right-click itself never starts a read. Any later AI file access depends on the user's prompt and tool execution.

## Features

- **Reference a file:** Right-click a file in the DSH file tree; the shared DSH context menu offers **插入路径到对话框** (Insert path), which inserts its path as plain text.
- **Reference a folder:** Right-click a folder and choose **插入路径到对话框** to insert a directory path ending in `/`.
- **Reference selected lines:** Select one or more lines in a text-file preview and right-click; the menu contains only **加入选中行到对话框** (Add selected lines to chat), or **插入路径到对话框** (Insert path) while the source line mapping is not ready). Example:

  ```text
  /Users/me/project/src/app.ts 第 12–20 行
  ```

- **Draft-safe insertion:** Uses DSH's `inputActions.captureInsertion` and `insertText` APIs. It does not send the message or replace existing draft text.
- **Paths with spaces:** Paths are inserted verbatim as plain text, not as DSH `@file` reference chips.

## Installation

Requires DeepSeek Harness desktop `0.3.0-rc.3` or a newer 0.3.x (`engines.dsh`). On the **Plugins** page choose **Add plugin** and pick this directory, or have an agent call `plugin_manager` with `install_bundle` and this directory's absolute path. The plugin then contributes to DSH's shared file context menu; client changes reach open pages through HMR.

### Install from a local checkout

```sh
git clone https://github.com/keliyang223/dsh-file-to-chat.git
cd dsh-file-to-chat
# Then install the absolute directory from the Plugins page or install_bundle.
```

### Uninstall

Disable and remove the plugin on the **Plugins** page.

## Usage

1. Open DSH Web and locate a file or folder in the left-hand file tree.
2. Right-click a file or folder and choose **插入路径到对话框** (Insert path) from the shared DSH menu. The path is inserted into the current draft.
3. To reference a line range, select one or more lines in the right-hand text preview, right-click, and choose **加入选中行到对话框** (Add selected lines to chat).
4. Review the draft and decide whether to send it.

Example:

```text
/Users/me/notes/my file.md 第 3–8 行
```

## Line numbers and supported content

- A selection must be wholly contained in the body of one file preview.
- For Markdown, the plugin preloads the opened source in the background. A successful source read is also cached by path and reused by a new preview or session when its rendered Markdown matches the snapshot; failed reads are retried twice with backoff. Right-click resolves against the cache synchronously and never waits for a request. While the source is loading, reloading, or failed, the path-only menu item says so (`源码未就绪` / `源码读取失败`). If the source is loaded but the selected block is ambiguous or unsupported, it inserts only the file path without guessing line numbers. A successful Markdown citation covers the selected block's source lines, not necessarily only the selected words.
- For other text renderers, it prefers explicit line markers; without markers it counts newline characters in preview text. In paginated previews, only currently loaded and displayed lines can be referenced.
- Paths containing control characters are not inserted.
- Paths and line ranges are plain text, not a structured attachment; they do not force the AI to read only those lines, and the AI still needs a file tool to inspect the file.
- The plugin observes DSH file-tree and preview DOM markers. A future DSH UI change to those markers may require a compatibility update.

## Development and tests

The repository includes the prebuilt browser client at `lib/client.js`. Normal installation does not require a bundler, a separate React dependency, or an install-time build step.

```sh
npm run build
npm test
```

Tests cover path references, selected-line coordinates, menu insertion, and non-submission behavior.

## Implementation overview

- `package.json`: DSH Web client manifest and bundle declaration.
- `cordis.patch.yml`: Adds the `ui-file-to-chat` client entry to the Web profile.
- `lib/index.js`: No-op host-side plugin entry.
- `lib/client.js`: File and directory context-menu contributions, preview selection-to-line mapping, and draft insertion.
- `test/client.test.mjs`: Client behavior tests.
