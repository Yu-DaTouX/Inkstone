---
name: image
description: Generating or editing images (illustrations, posters, covers, avatars, background removal); read before writing prompts or choosing sizes.
---

# 生图

写 JSON 请求文件到项目内后执行 `yan image generate --request-file image.json`，生成图片会自动作为产物挂到回复。

## 请求字段

| 字段 | 说明 |
| --- | --- |
| `prompt` | 必填。完整提示词；宿主和模型不会替你补全细节 |
| `provider` / `model` | 仅用户明确指定时填写（`provider`: `codex`/`openai`/`compatible`/`google`/`doubao`/`local`），否则省略按设置自动选 |
| `size` | 正方形 `1024x1024`、竖图 `1024x1536`、横图 `1536x1024`。**注意：`codex` 通道会忽略 `size` 字段** |
| `quality` / `background` / `format` | `quality`: `auto`\|`low`\|`medium`\|`high`；`background`: `auto`\|`transparent`\|`opaque`；`format`: `png`\|`jpeg`\|`webp` |
| `mode` + `sourcePaths` | 改图填 `"mode": "edit"`，`sourcePaths` 填项目内参考图（≤4 张、每张 ≤20 MB） |
| `description` | 可选，给用户的一句话说明 |

## 关键约定（易踩坑）

1. **画幅比例双写**：用户要求特定比例/尺寸时，既填 `size`，也**必须在 `prompt` 末尾写出比例**（如 `Square image, 1:1 aspect ratio, 1024x1024 pixels.`）——这是 ChatGPT `codex` 通道唯一生效的比例控制方式；用户未提尺寸则不要自行指定。
2. **忠实还原**：用户给了完整提示词就原样使用；画面文字逐字用引号写出（无文字写明「不要出现任何文字」）；不擅自添加未要求的元素或改掉指定风格。
3. **生成后复查**：读返回的 `path` 核对主体、文字与比例；严格比例不符或文字错别字时重试一次，仍不符如实告知。失败把错误原样反馈，不静默换服务。
4. **何时不用**：精确数据图表用 `visual-answer`（mermaid/`yan-chart`），精确文字排版海报优先用 `artifact` 技能，生图仅作素材。
