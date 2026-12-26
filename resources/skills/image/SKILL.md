---
name: image
description: Generate/edit images or remove backgrounds. Read before prompts or sizing.
---

# 生图

直接传 `--prompt` 或通过 `--request-file -`（stdin）传入 JSON，无需在项目内建临时文件；生成的图片会自动作为产物挂到回复：

```bash
yan image generate --prompt "深色圆角方形的砚应用图标"
yan image generate --request-file - <<'EOF'
{"prompt":"...","size":"1024x1024"}
EOF
```

## 请求字段

| 字段 | 说明 |
| --- | --- |
| `prompt` | 必填。写清主体、文字、风格和用户指定的尺寸 |
| `provider` / `model` | 仅用户明确指定时填写（`provider`: `codex`/`openai`/`compatible`/`google`/`doubao`/`local`），否则省略按设置自动选 |
| `transport` | GPT 订阅默认直连 `images` 生成和编辑 PNG，不经聊天模型、不自动重试。JPEG、WebP 或指定聊天模型时沿用原路径。可用 `"provider":"codex","transport":"responses"` 显式选择原路径。直连的返回模型以服务端报告为准，`unknown` 表示未报告。 |
| `size` | 示例：正方形 `1024x1024`、竖图 `1024x1536`、横图 `1536x1024`。`codex` 会传递此字段，实际尺寸以返回图片为准 |
| `quality` / `background` / `format` | `quality`: `auto`\|`low`\|`medium`\|`high`；`background`: `auto`\|`transparent`\|`opaque`；`format`: `png`\|`jpeg`\|`webp` |
| `mode` + `sourcePaths` | 改图填 `"mode": "edit"`，`sourcePaths` 填项目或砚产物目录内的参考图（PNG/JPEG/WebP，≤4 张、每张 ≤20 MB） |
| `description` | 可选，给用户的一句话说明 |

## 关键约定（易踩坑）

1. **画幅比例双写**：用户指定比例或尺寸时填 `size`，自行撰写的 `prompt` 也写明比例；用户未指定则省略。
2. **忠实还原**：用户给了完整提示词就原样使用，不追加要求。自行撰写时，画面文字逐字用引号写出（无文字写明「不要出现任何文字」）；不擅自添加未要求的元素或改掉指定风格。
3. **生成后复查**：能看图时读 `summary.path` 指向的图片，核对主体、文字与比例；不能看图则说明未核实。严格比例不符或文字错别字时重试一次，仍不符如实告知。失败说明原因，不泄露凭据，不静默换服务。
4. **何时不用**：精确数据图表用 `visual-answer`（mermaid/`yan-chart`），精确文字排版海报优先用 `artifact` 技能，生图仅作素材。
