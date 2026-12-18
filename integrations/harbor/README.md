# 砚 · Harbor 适配

把砚以无头模式（`--yan-run`）接入 [Harbor](https://github.com/harbor-framework/harbor)，用于 Terminal-Bench 2.0 等测评。砚在任务容器内运行完整主进程，但不开窗口：会话、工具、子代理与审批守卫都和桌面版相同。

## 无头模式

```sh
inkstone-run task.json          # Linux 包内：resources/headless/inkstone-run
electron . --yan-run=task.json  # 开发版
```

`task.json`：

| 字段 | 说明 |
| --- | --- |
| `prompt` / `promptFile` | 任务文本；`promptFile` 相对任务文件 |
| `cwd` | 绝对路径，作为会话工作目录 |
| `model` | 可选，`provider/id`（只按第一个 `/` 拆分） |
| `thinking` | 可选，思考档 |
| `permissionMode` | 可选，`danger` 或 `all`；不填沿用砚的默认值 |
| `timeoutSec` | 可选，默认 3600；超时会先中止本轮 |
| `outDir` | 可选，默认是任务文件所在目录 |

输出写到 `outDir`：`events.jsonl` 记录事件流，`result.json` 记录状态、最终回复、会话文件、token/费用和错误。退出码：完成为 0，失败或停止为 1，出错为 2，超时为 124。

无人值守时：审批请求得不到答复，按现有逻辑当作「无人应答」处理；提问会立即按超时处理，模型按现有提示「在已授权范围内继续并说明假设」往下走。`inkstone-run` 每次运行都会新建一套独立的数据目录，关闭遥测；以 root 运行时只加 Chromium 的 `--no-sandbox`，砚自己的守卫不受影响。

## 构建与冒烟（WSL / Linux 上的 Docker）

```sh
# 先在主机上生成 resources/pi-runtime（npm run vendor:pi）
docker run --rm -v "$PWD":/src:ro -v "$PWD/.tmp/linux-build":/out node:24-bookworm bash /src/integrations/harbor/build-linux.sh
docker run --rm -v "$PWD":/src:ro -v "$PWD/.tmp/linux-build":/bundle:ro node:24-bookworm bash /src/integrations/harbor/smoke-linux.sh
```

冒烟测试用的是 `debug/lib/fake-model.mjs` 假模型，不调用真实模型。

## 在 Harbor 中运行

```sh
PYTHONPATH=integrations/harbor harbor run --dataset terminal-bench@2.0 \
  -a inkstone_agent:InkstoneAgent -m <provider>/<model> \
  --ak bundle_url=<inkstone-linux-x64.tar.gz 的地址>
```

- `--ak` 支持：`bundle_url` / `bundle_path`（二选一）、`permission_mode`、`thinking`、`timeout_sec`。
- 主机环境里以 `_API_KEY`、`_AUTH_TOKEN`、`_BASE_URL` 结尾的变量会转发进容器，也可以用 `--ae KEY=VALUE` 传入。
- 安装时用 apt 装 Electron 需要的共享库，镜像里没有 apt 时跳过这一步。

- 砚的退出码 1（失败或停止）和 124（超时）仍交给验证器打分，只有 2（砚自身无法运行）才算 agent 异常。
- `-m` 的值原样作为砚的 `provider/id`；Harbor 的 LiteLLM 认不出这个名字时，只会打印一条警告。

已用 Harbor 0.29.0 验证：在 ubuntu:24.04 任务镜像里，安装、运行、token 回填到 AgentContext 都跑通了，用的是假模型。
