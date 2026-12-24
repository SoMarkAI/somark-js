# somark-js

[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/somark-js)](https://www.npmjs.com/package/somark-js)

[SoMark](https://somark.ai) 官方 JavaScript/TypeScript SDK 与命令行工具。

这个仓库是 SoMark SDK + CLI 统一规范的 JavaScript/TypeScript 实现。Python 实现在 [`somark-py`](https://github.com/SoMarkAI/somark-py)。同一个产品目标，两种语言生态。

## 安装

```bash
npm install somark-js
```

## 登录

```bash
somark login                    # 在浏览器里授权
somark login --region global    # 指定站点：cn（国内站 somark.cn）或 global（海外站 somark.ai）
somark login --api-key sk-...   # 改为导入已有的 API Key
somark login --url <私有化部署地址> --api-key <key>   # 使用私有化部署
somark use api                  # 或 oxr（OXR Free API）、private（私有化部署）
somark auth status
somark logout
```

`login` 会打开浏览器。你确认项目后，CLI 把这次会话存进系统凭据库（Windows 凭据管理器、macOS 钥匙串、Linux Secret Service），不写入任何文件。会话和 API Key 同时存在时，用配置时间更晚的那一种。`SOMARK_LANG=zh|en` 可指定语言，默认站点也随之决定。`use` 在 `api`（SoMark API）、`oxr`（OXR Free API）、`private`（私有化部署）之间切换，`login` 会切回 `api`。`auth status` 查看当前服务是否可用。

会话只属于 CLI。在代码里请传 Key：`new SoMark({ apiKey })`。

## 可选解析功能

两个功能默认都关闭，大多数文档不需要打开。

| 参数 | 什么时候打开 | 打开后的变化 |
| --- | --- | --- |
| `--page-rotate` | 扫描件或拍照的页面横着、倒着，或者解析出来文字错乱、顺序不对 | 页面方向矫正：解析前先把页面转正，返回的坐标仍以原页面为准 |
| `--word-tracing` | 需要逐字定位，例如在原文上高亮某个词、点击跳转到原文位置 | 字符级回溯：JSON 的文本块多出 `chars`，JSON 会增大数倍 |

```bash
somark parse scan.pdf --page-rotate
somark parse report.pdf --word-tracing --formats json --out report.json
```

`chars` 的每一项是 `[start, end, x1, y1, x2, y2]`：`content.slice(start, end)` 就是对应的文字，后四个数是以 `page_size` 像素为单位的框。没有 `chars` 的块表示没有逐字坐标，请改用块的 `bbox`。`--word-tracing` 总会请求 JSON。在代码里通过 `extractConfig` 的 `enablePageRotate` 和 `enableWordTracing` 开启。私有化部署需要自身支持这两个功能。

## 文档

官方文档请阅读：[docs.somark.tech/documentation](https://docs.somark.tech/open-source-tools)。

认证、CLI、SDK 示例、异步任务、本地预览、PDF 工具、API 参数和错误处理都在那里。README 只保留入口信息，避免长成另一份更难维护的文档。

## 环境要求

- Node.js 18+
- 远程解析和用量查询需要浏览器登录（CLI）或 SoMark API Key。`somark usage` 返回整个账户的剩余页数，以及各项目已经用掉的成功页数。日期和 `--project-id` 只筛选用量，不改变剩余页数
- 本地 PDF 工具与 SoMarkDown 预览不需要登录

## 许可证

Apache-2.0
