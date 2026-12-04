---
name: office
description: Reading, editing, or creating Word, Excel, PowerPoint, or PDF files.
---

# 办公文件

不要用口头「已修改」代替真实写入磁盘；改完必须重读核对。

## 1. 读取与环境检查

- 读取文字内容先用 `yan office read --path <文件>`（Word 段落、Excel 单元格含公式、PPT 含备注、PDF 正文；不含版式/图片/样式）。
- 首次修改前运行本技能目录下的环境检查脚本（将目录替换为本技能实际目录，**不按项目 cwd 定位**）：
  ```bash
  python "<本次读取的 SKILL.md 所在目录>/scripts/check_env.py"
  ```
- 缺 Python 或 `python-docx` / `openpyxl` / `python-pptx` / `pypdf` 时**不要自行安装**，如实告知缺失库与安装命令（或走 `capabilities` 技能），不要手拼 XML 冒险修改。

## 2. 备份与修改边界

- 修改已有文件前，必须先复制到不覆盖已有文件的备份路径（如 `报告.backup.docx`）并告知位置；已提交到 Git 也不能跳过备份。文件被 Office 占用时请用户先关闭。
- **Word / PPT**：写短 Python 脚本仅改目标段落/run（保留原样式）或 `prs.slides[i]` 形状文本与备注。
- **Excel（openpyxl）**：公式以 `=` 开头；不要用 `data_only=True` 读取后再保存（会丢公式）。openpyxl 不重算公式，需计算值且有 LibreOffice 时用 `soffice --headless --convert-to xlsx`，否则提示用户打开后重算。
- **PDF**：只读与提取（`yan office read` 或 pypdf）。不要尝试修改已有 PDF 的版式；需新 PDF 时先生成 docx 再用 `soffice --headless --convert-to pdf` 转换。
- 复杂排版、修订批注、宏、透视表与扫描件 OCR 不保证支持，遇到如实说明。

## 3. 改完核对

再次运行 `yan office read --path <文件>` 核实写入结果，汇报具体改动位置与前后值，并提示用户在右栏预览或用原应用核对版式。
