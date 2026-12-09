# mz_automanga

pi 插件：根据剧本自动创作漫画。流程由代码严格线性编排，创作由一组专职子 agent 完成；默认使用 [Agnes Image 2.5 Flash](https://www.agnes-ai.com/zh-Hans/docs/agnes-image-25-flash) 生成图片（可通过 `ImageProvider` 替换模型），**文字与气泡直接画进图片**。内置只读 Web 预览：漫画画面、角色人设图与单页阅读，不提供写操作。

详细设计文档见 [`doc/README.md`](doc/README.md)。

## 安装

```bash
# 开发期直接加载
pi -e /root/mz_automanga

# 或作为本地包安装
cd /root/mz_automanga && pi install ./
```

依赖由 pi 宿主提供（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、`@earendil-works/pi-tui`、`typebox`），无需 `npm install`。

## 复制到项目的 `.pi`（不走 `pi install`）

推荐把插件作为**独立包目录**放在项目扩展目录下（可被 `.pi/extensions/*/package.json` 自动发现）：

```bash
mkdir -p <项目>/.pi/extensions/mz_automanga
cp -R /root/mz_automanga/extensions \
      /root/mz_automanga/src \
      /root/mz_automanga/prompts \
      /root/mz_automanga/package.json \
      <项目>/.pi/extensions/mz_automanga/
```

目录应为：

```text
<项目>/.pi/extensions/mz_automanga/
├── package.json                 # pi.extensions 指向 ./extensions/mz-automanga.ts
├── extensions/mz-automanga.ts   # 入口（必需）
├── src/                         # 运行时代码 + Web 静态资源（必需）
└── prompts/                     # 角色系统提示词（必需）
```

也可以平铺进 `.pi/`：

```bash
cp -R /root/mz_automanga/extensions /root/mz_automanga/src /root/mz_automanga/prompts <项目>/.pi/
```

此时为：

```text
<项目>/.pi/extensions/mz-automanga.ts
<项目>/.pi/src/
<项目>/.pi/prompts/
```

注意：**不要把 `package.json` 复制成 `<项目>/.pi/package.json`**；它会覆盖/干扰该目录的自动发现（实测会导致扩展不加载）。平铺方案不需要 `package.json`。

必需文件只有：`extensions/mz-automanga.ts`、`src/**`、`prompts/**`。不需要复制 `tests/`、`doc/`、`README.md`、`.git`、`node_modules`（宿主提供 peer 依赖）。

项目本地扩展需要项目信任：首次在 TUI 中确认，或用 `pi -a`。Agnes Key 不随插件复制，仍需 `AGNES_API_KEY`（国际站）或 `AGNES_CN_API_KEY`（国内站），也可用 `/manga key` 设置。

## 快速开始

```text
/manga init --script ./script.md        # 单个文件
/manga init --script ./chapters/        # 目录：递归读取 .md/.markdown/.txt/.text
/manga init --script ./chapters/ --unit 1   # 长剧本：直接指定第 1 个工作单元
# 或交互式：/manga init   → 输入剧本路径 → 书名 → 初始备注 → 角色参考图 → 画风/比例 → 改编等级

/manga key            # 第一次出图前设置 Agnes API Key
/manga next           # 推进：剧本分析
/manga status
/manga web start --port 45871   # 默认绑定 0.0.0.0，只读、无鉴权
```

不带 `--title` 的剧本文件会在创建项目时读取前 1600 字生成临时标题；剧本分析完成后，自动标题会替换为分析师基于全文内容给出的 `titleSuggestion`。目录输入默认使用目录名，显式书名始终优先。

### 长剧本 / 超大型剧本

框架在 `init` 时读取完整输入并自动判断策略，不需要用户手动切文件：

| 总字符数 / 结构 | 策略 | 行为 |
|---|---|---|
| ≤ `source.splitThresholdChars`（默认 60,000） | `single` | 沿用单篇流程，整份剧本作为一个工作单元 |
| > 阈值，且有章节/文件边界 | `chaptered` | 自动按文件或标题切分，每个章节一个项目；创建系列清单 |
| > 阈值，且没有可用标题 | `chunked` | 按段落/句子边界切成不超过 `maxUnitChars` 的块 |
| 单个章节仍超过 `maxUnitChars` | `chunked` | 该章节继续切块，并标记为 chunk 单元 |

规则：

- `source/script.md` 永远只保存**当前工作单元**，不是整本书；
- 完整单元清单写入 `source/plan.json`，单元文本写入 `.automanga/series/<id>/units/`；
- 新项目会记录 `source.strategy / unitId / unitIndex / totalUnits` 和 `series`；
- 非交互模式默认选择第一个单元；交互模式会列出单元让用户选择；
- 后续用 `/manga units` 查看计划，`/manga next-unit` 创建或切换到下一单元；`/manga auto-run` 会自动完成所有剩余单元；
- 旧项目（升级前已把整本书写进 `source/script.md`）可用 `/manga split-source` 原地切分，完整原文备份为 `source/script.full.md`；
- 每个单元是独立项目，失败/重跑不会影响其他章节，Web、QA、导出也按单元隔离。

`script_analyst` 只分析当前单元，并必须填写 `analysis.scope`（首句/末句原文）；流水线会校验 `lastQuote` 是否真的落在单元结尾，防止“只读了前 50 KB 就保存成功”。

典型流程：

```
init
 → script_analysis（先确定改编等级；剧本分析师自判形态并拆解）
 → [script_gate]（有问题才逐条询问；可“按建议假设继续”）
 → design（导演同时产出 bible、角色立绘提示词与 refs）
 → character_images（生成角色立绘）
 → [cast_gate]
 → storyboard（逐页分镜 + 最终提示词/lettering，对白 ≤2 条/格）
 → [storyboard_gate]（出图前确认）
 → image_gen（逐格串行出图）
 → qa（结构/文字完整性）→ [repair]（可选 1 轮）
 → [review]（可选：AI 视审，问题格自动重画，每格最多 3 次）
 → build（默认导出仅图片 ZIP，可选 CBZ）
 → [final_gate] → done
```

方括号为人工闸门。`/manga auto on` 可跳过闸门（仍做校验），`/manga run-all` 跑到当前项目结束；`/manga auto-run` 等价于连续执行这两条命令，并在长文/章节模式下**自动逐单元跑到整本结束**。

视觉审阅 `review` 不属于 `next` / `run-all` / `auto-run` 的自动流程，只有显式运行 `/manga review`（或 `/manga run reviewer`）时才会触发。

分镜阶段会先用场景数、节拍数和原文篇幅生成全篇页计划：即使分析师把 `pageEstimate` 估得过高，也会收紧到内容能支撑的页数，并把每页限定到独立的节拍区间，避免后半段用“回响/重放/总结”页重复剧情。

## 命令

| 命令 | 作用 |
|---|---|
| `/manga init [--script <文件\|目录>] [--unit <序号\|id\|标题>] [--title <书名>] [--note <初始备注>] [--refs <图片\|目录>] [--ref-mode direct\|restyle] [--style <preset>] [--adaptation strict\|balanced\|free]` | 新建项目；无参数时进入交互；长剧本自动切分并默认选择第一个单元；初始备注供剧本分析参考；`--refs` 导入角色参考图，`direct` 直接使用，`restyle` 跟随画风重绘 |
| `/manga units` | 查看当前系列的章节/分块清单与对应项目 |
| `/manga next-unit [序号\|id]` | 创建或切换到下一个工作单元；已完成/已创建的单元会直接打开 |
| `/manga split-source [序号\|id]` | 迁移旧项目：把整本 `source/script.md` 切成单元并切换；原文件备份为 `source/script.full.md` |
| `/manga status` | 阶段、页/格、闸门、当前绘制模型、Web 地址 |
| `/manga next` / `/manga step` | 后台推进下一阶段 |
| `/manga run-all` | 后台跑完剩余流程（遇到闸门会停） |
| `/manga auto-run` | 开启全自动并后台跑完剩余流程；`chaptered/chunked` 项目会逐单元自动推进直到整本完成 |
| `/manga run <role>` | 运行指定角色（`script_analyst` / `director` / `storyboard` / `editor` / `repairer` / `reviewer`） |
| `/manga approve [意见]` | 通过当前闸门并继续 |
| `/manga revise <意见>` | 按意见重做当前闸门产物 |
| `/manga pause` / `/manga resume` / `/manga abort` | 暂停 / 恢复 / 中止 |
| `/manga web start\|stop\|status\|restart --port <端口> [--host H] [--open]` | 开关只读预览；端口不会随机分配 |
| `/manga regen [<page-001/panel-01> ...] [--note "更暗"] [--final]` | 加入串行重画队列；可连续追加多格，同一格在队列中时不会重复入队；不带参数时查看队列并继续处理 |
| `/manga cast [--regen]` | 查看/重生成角色立绘 |
| `/manga prompt <page-001/panel-01>` | 查看最终提示词 |
| `/manga qa` | 重新结构审校 |
| `/manga review [--resume\|--fresh]` | AI 视觉审阅已生成画面：检查文字清晰/错字/气泡/角色/画风；有 blocker/major 问题的格子自动重画，每格最多 3 次；简短报告写入 `qa/review-report.md`（不在对话中展开）。审阅中断后，下次运行会询问继续上次进度、重新开始或取消；`--resume` / `--fresh` 可跳过询问 |
| `/manga style [preset]` | 查看/切换画风（会重做立绘、提示词、画面） |
| `/manga models [role] [provider/id]` | 逐角色设置模型 |
| `/manga provider [id] [--model <model>]` | 切换绘制模型提供方：`agnes`（国际站，免费，默认）、`agnes-cn`（国内专用，免费，使用独立 Key）或 `ark`（火山方舟 Seedream，付费）；无 id 时交互选择提供方 |
| `/manga config` | 查看有效配置（Key 已脱敏） |
| `/manga auto on\|off` | 全自动模式（跳过闸门） |
| `/manga key [--provider <id>] [--test] [--key <key>]` | 设置/测试当前或指定图像模型的 Key |
| `/manga doctor` | 检查状态、锁、文件、Key |
| `/manga open [slug]` | 列出/切换项目 |
| `/manga rollback [runId]` | 从运行快照回滚产物 |
| `/manga export [--cbz]` | 重新导出；默认仅图片普通 ZIP，`--cbz` 导出 CBZ |
| `/manga compress` | 生成/刷新 Web 用 <500 KB 预览图 |

角色 id：`script_analyst`、`director`、`storyboard`、`editor`、`repairer`、`reviewer`。`director` 同时负责角色立绘提示词，`storyboard` 同时负责最终图像提示词与 lettering，`reviewer` 只做视觉审阅与问题报告，不改页面。`reviewer` 需要支持图片输入的模型；可用 `/manga models reviewer <provider/id>` 单独指定。

主 agent 也可以调用 `manga_team` 工具（`executionMode: "sequential"`，耗时动作后台启动后立即返回）。

## 后台状态

运行期间底部状态栏显示：标题、阶段、角色、进度、累计 token、耗时、Web 开关；编辑区上方的面板显示：

- 四道闸门状态；
- 进度条与 `step/total`；
- 当前动作（例如 `page-002/panel-03 · 读取 pages/page-002.json`）；
- 项目累计输入/输出 token、**当前子 agent 实时 token**、费用、耗时；
- 当前绘制模型（`provider/model`）；
- 子 agent 的上下文用量（可用时）；
- Web 地址或“未启动”；
- 待确认问题与最近错误。

子 agent 的 token 由嵌套会话的进度事件实时回传，角色运行期间即可看到，不需要等阶段结束。`/manga status` 会额外显示任务标签、是否已结束、最近工具调用、本角色 token、上下文与任务错误。

剧本分析完成且不需要用户澄清时，`script` 闸门会立即标记为通过；只有存在 `blocker/major` 问题（或 `always` 策略下的任何问题）时才停在剧本确认闸门。

## 输出

默认工作区 `<cwd>/.automanga/projects/<slug>/`：

```
project.json              标题、画风、比例、尺寸、改编等级、闸门
state.json                阶段、闸门、运行记录、统计
source/script.md          当前工作单元（single 模式为完整剧本；长文模式只含当前单元）
source/plan.json          源文本策略、单元清单与阈值
source/units/unit-XXX.md  当前单元副本（长文模式）
source/inputs.json        原始输入路径、是否目录、文件清单、策略、所选单元、初始备注、参考图记录
source/inputs.json        原始输入路径、是否目录、文件清单、初始备注、参考图记录
source/user-note.md       用户初始备注（仅非空时创建，剧本分析参考）
source/character-refs/    用户角色参考图与 manifest.json（仅导入时创建）
source/analysis.json      剧本形态、场景、问题、假设
source/clarifications.md  用户对问题的回答
bible.json                世界观、画风锁定、角色卡
characters/<id>/ref.png   角色立绘
characters/<id>/ref.prompt.txt
pages/page-XXX.json       分镜 + 最终 prompt
pages/page-XXX/panel-XX.png
qa/report.json|md         审校报告
qa/review/page-XXX.json   AI 视觉审阅的每页原始结果
qa/review-progress.json    审阅中断检查点（完成或放弃后自动删除）
qa/review.json             AI 审阅汇总（含未解决格子）
qa/review-report.md        最简问题报告（不打印到对话）
.runs/<runId>/            每次角色运行的 prompt 快照与产物快照
.web/<相对路径>.png        Web 压缩预览缓存（每张 <500 KB，不修改原图）
.automanga/series/<id>.json  系列清单：输入路径、策略、单元与对应项目
.automanga/series/<id>/units/  每个单元的原文副本
exports/<slug>.zip        默认：仅图片的普通 ZIP
exports/<slug>.cbz        可选：漫画 CBZ
```

## 画风

| preset | 比例 | 说明 |
|---|---|---|
| `manga-bw` | 3:4 | 黑白漫画、网点、高对比 |
| `manhua-color` | 3:4 | 全彩国漫、赛璐璐上色 |
| `anime-color` | 3:4 | 日漫、日系线稿、彩色彩绘 |
| `webtoon` | 9:16 | 竖屏条漫、纵向滚动 |
| `custom` | 可选 | 自定义风格描述 |

`manga-bw` 会在画风串、每个出图请求与 negative 中重复颜色锁（`black and white / monochrome / no color`）。即使旧项目的提示词里只有“seinen manga”，出图阶段也会自动补上颜色锁；生成后的 PNG 还会做一次确定性灰度化兜底，避免模型忽略提示词而输出彩色。

所有画风都会追加：

```
clean black comic lettering, rounded white speech bubbles with thin black outlines,
no watermark, no signature, no text other than the specified lettering
```

## 改编等级

创建项目时（或首次剧本分析前）必须选择剧本整理与分镜的改编程度：

| 等级 | 名称 | 规则 |
|---|---|---|
| `strict` | 完全尊重剧本 | 不新增/改动剧情、人物、关键对白与结局；只做分场、可视化与必要顺序整理 |
| `balanced` | 适当调整改写 | 保留主线、关键事实/台词与结局；可调整节奏、合并/拆分场景，补充过渡、旁白与心理活动 |
| `free` | 由 agent 按需自由调整 | 以剧本为素材，按漫画节奏自由重组，可增补过渡、反应、旁白、心理活动与对白 |

空镜与文字规则：

- 纯空镜 = 无角色且无对白/旁白/心理活动的格子。
- 每页最多 1 个纯空镜，禁止连续两格纯空镜；超限会触发分镜校验重试。
- 纯空镜必须承担转场/时间/情绪变化，并补一条 `narration` 或 `thought`。
- 原文只有景物描写时，优先补角色反应、心理活动或说明性旁白；旁白与对话不再限定字数，长句可按原文顺序拆成多条气泡。
- QA 会报告纯空镜与连续空镜，便于在出图前复查。

## 角色参考图

`/manga init` 会询问是否有角色参考图，也可以直接传：

```bash
/manga init --script ./story.md --refs ./refs/ --ref-mode restyle
/manga init --script ./story.md --refs ./protagonist.png --ref-mode direct
```

支持单张图片或目录，递归收集 `.png` / `.jpg` / `.jpeg` / `.webp`，并复制到：

```text
source/character-refs/
source/character-refs/manifest.json
```

两种使用方式：

| 模式 | 行为 |
|---|---|
| `direct` | 不调用图像模型，直接把用户图复制为角色立绘（保留原格式：png/jpg/jpeg/webp）；分镜引用实际 `refSheet` 路径 |
| `restyle` | 把用户图作为身份参考，按当前画风重新生成角色设定图 |

导演会读取清单，把匹配的参考图写入角色的 `userRefs`；匹配不确定时由代码按文件名与角色名/id 兜底。若剩余图片数与角色数正好相等，会按顺序配对。

## API Key

按当前图像提供方解析：

1. 环境变量：`AGNES_API_KEY`（agnes，默认）、`AGNES_CN_API_KEY`（agnes-cn，国内站）或 `ARK_API_KEY`（ark）
2. `~/.pi/agent/mz-automanga.json` 的 `providers.<id>.apiKey`（文件必须 0600；agnes 兼容旧的 `agnes.apiKey`）
3. `/manga key [--provider <id>]` 交互输入（会提示回显风险）

国内外 Agnes 是两个独立提供方，Key 分开保存、互不复用：国际站 `agnes` 使用 `AGNES_API_KEY`，
国内站 `agnes-cn` 使用 `AGNES_CN_API_KEY`。

Key 不会写入项目目录、不会进入角色提示词、日志中会脱敏。

## Web 预览

- 端口必须手动指定：`--port <1–65535>`，或在配置里显式设置 `web.port`。**没有默认随机端口，也不会在占用时自动加 1**；未指定或被占用会直接报错。
- `/manga web start --port 45871`、`/manga web stop`、`/manga web status`、`/manga web restart --port 45871`。`web.port` 默认为 0（未配置），此时必须带 `--port`。
- 默认绑定 `0.0.0.0`，同一局域网可直接访问；可用 `--host 127.0.0.1` 限制为本机。
- **无 token、无鉴权**。请只在可信网络使用，或显式绑定回环地址。
- **框架层只读**：HTTP 方法白名单仅允许 `GET`/`HEAD`，其他方法在路由前直接返回 405 与 `Allow: GET, HEAD`；页面只提供项目选择、漫画网格、**角色人设图**、单页阅读，没有写接口、不叠加气泡（文字已在 PNG 里）。
- 媒体地址为 `/media/<项目 slug>/<项目相对路径>`，中文 slug 与文件名会正确 URL 编码；页面快照中的路径自带 `pages/` 前缀。
- **PNG 预览图会压缩到 500,000 字节以下**：`/manga web start` 前自动在 `.web/` 生成缓存；新出图也会自动生成。HTTP 服务只读取压缩缓存，不在请求中写文件。direct 模式导入的 JPEG/WebP 原图不做重编码，直接按原图返回（PNG 以外的格式没有内置解码器）。
- 页面网格已加大，漫画按页展示更大的画面，点击可继续放大阅读；每格左上角显示 `页号/该页图片号`（例如 `3/2` 表示第 3 页第 2 格），悬停/标题可看到 `page-xxx/panel-xx`，方便 `/manga regen` 定位。人设图同样适配页面宽度。
- **移动端适配**：`viewport-fit=cover` + 安全区变量；≤720px 顶栏分两行、触控目标 ≥44px；漫画网格按宽度降为 2 列/单列；阅读器支持左右滑动切换与移动端底部按钮。前端按 ES modules + 分文件 CSS 组织（`assets/js/*`、`assets/css/*`），无构建步骤。
- 图片直接流式返回，支持 Range/ETag；服务端不缓存图片字节。

## 小内存设计

- 图片只请求 URL 模式，响应体 64 KB 块流式写盘，超过 32 MB 中止；不整块读入内存。
- 参考图优先用 Agnes 原始 URL，避免 base64 膨胀；只有 URL 不可达才读本地文件。
- 角色会话逐页运行，结束即 `dispose()`；不把图片放进会话上下文。
- Web 压缩图按需生成并缓存到 `.web/`，一张一张处理；ZIP/CBZ 逐文件流式打包。
- 日志按 2 MB 轮转，流式预览只保留末尾 160 字符。

## 配置

`~/.pi/agent/mz-automanga.json`（0600）可覆盖默认值，例如：

```json
{
  "workspace": ".automanga",
  "style": "manga-bw",
  "agnes": { "apiKeyEnv": "AGNES_API_KEY", "timeoutMs": 240000 },
  "providers": {
    "agnes-cn": { "baseUrl": "https://api.agnes-ai.cn/v1", "apiKeyEnv": "AGNES_CN_API_KEY" }
  },
  "image": { "draftSize": "1K", "finalSize": "2K", "maxRefs": 4 },
  "agents": { "thinkingLevel": "medium", "maxAttempts": 2 },
  "gates": { "script": "auto", "cast": "always", "storyboard": "always", "final": "always" },
  "web": { "host": "0.0.0.0", "port": 45871, "open": true },
  "qa": { "vision": false, "repairRounds": 1 },
  "source": { "maxUnitChars": 60000, "splitThresholdChars": 60000, "maxStoryboardPagesPerUnit": 40, "maxInputBytes": 67108864 }
}
```

闸门策略：`auto`（script 仅在有 blocker/major 时问）、`always`、`off`。

## 扩展图像模型

出图代码集中在 `src/imagegen/`，主程序只依赖两个契约：

- `ImageProvider`：单个图像模型的 `generate()` / `test()`；
- `ImageGenWorkspace`：存储与后处理端口（页面读写、版本、sourceUrl、灰度、Web 预览）。

内置三个提供方：

| provider | 模型 | 费用 | 默认模型 |
|---|---|---|---|
| `agnes` | Agnes Image 2.5 Flash（国际站） | 免费 | `agnes-image-2.5-flash` |
| `agnes-cn` | Agnes Image 2.5 Flash（国内站，`api.agnes-ai.cn`） | 免费 | `agnes-image-2.5-flash` |
| `ark` | 火山方舟 Seedream | 付费 | `doubao-seedream-5-5-261028` |

切换当前项目：

```text
/manga provider                # 交互选择提供方（无 UI 时只显示当前与可用提供方）
/manga provider agnes-cn       # 国内专用线路，使用独立的 AGNES_CN_API_KEY
/manga key --provider agnes-cn --test
/manga provider ark            # 交互选择 Seedream 模型（无 UI 时用默认模型）
/manga provider ark --model doubao-seedream-5-0-lite-260128
/manga key --provider ark --test
```

Ark 内置可选模型：`doubao-seedream-5-5-261028`（默认）、`doubao-seedream-5-0-pro-260628`、
`doubao-seedream-5-0-lite-260128`、`doubao-seedream-4-0-250828`；也可在交互菜单里输入自定义模型 id。
`/manga status` 会显示当前绘制模型。

或直接配置 `image.provider` / `image.model`。接入新模型只需实现 `ImageProvider` 并注册工厂：

```json
{
  "image": {
    "provider": "my-model",
    "providerOptions": { "baseUrl": "https://api.example.com" },
    "model": "my-model-v1"
  }
}
```

接口说明、目录结构与完整接入示例见 [`src/imagegen/README.md`](src/imagegen/README.md)；设计说明见 [`doc/image-generation.md`](doc/image-generation.md)。

## 测试

```bash
node --experimental-strip-types --test tests/*.test.ts   # 91 个用例
```

测试使用假角色运行器与本地 mock Agnes，零网络、零费用。覆盖：状态迁移/锁、工件白名单与 schema、剧本分析/lettering/空镜校验、角色参考图导入与 direct/restyle（含非 PNG 参考图保留）、分镜参考图缺失/非法路径校验、改编等级与提示词注入、黑白画风颜色锁与灰度兜底、Agnes/Agnes-CN/Ark 重试与流式下载上限、国内外 Agnes Key 分离、图片压缩到 <500 KB、AI 视觉审阅与每格最多 3 次重画、审阅中断检查点与确认续跑、手动重画队列去重与串行处理、Web 只读方法白名单/默认 0.0.0.0/SSE/Range/中文路径/人设图/非 PNG 直出、ZIP/CBZ 导出、完整流水线与缓存跳过、实时 token 回传与剧本闸门通过、图像模块 provider/workspace 解耦、Ark payload/尺寸映射、模型选择与状态显示、错误分层。

## 文档

- [`doc/README.md`](doc/README.md)：文档索引、章节编号对照与阅读顺序。
- [`doc/architecture.md`](doc/architecture.md)：架构、关键决策、目录、角色/阶段/闸门。
- [`doc/data-model.md`](doc/data-model.md)：运行时 JSON 数据模型。
- [`doc/pipeline.md`](doc/pipeline.md)：嵌套会话运行器与提示词组装。
- [`doc/image-generation.md`](doc/image-generation.md)：图像生成与模型提供方抽象。
- [`doc/web-preview.md`](doc/web-preview.md)：只读 Web 预览。
- [`doc/commands.md`](doc/commands.md)：命令、工具与后台任务。
- [`doc/configuration.md`](doc/configuration.md)：配置、API Key、画风与默认值。
- [`doc/operations.md`](doc/operations.md)：幂等、恢复、成本、低内存与安全。
- [`doc/development.md`](doc/development.md)：测试、实施计划与风险。
- [`doc/appendices.md`](doc/appendices.md)：提示词骨架、请求示例、API 对应。
- [`doc/history.md`](doc/history.md)：设计版本演进。

## 已知限制

- 图片中的中文由图像模型绘制，仍可能出现错字/糊字；用 `/manga review` 自动审阅并重画问题格（每格最多 3 次），或 `/manga regen` 手动重画。
- 视觉审阅需要手动运行 `/manga review`，不会在流水线中自动插入；审阅按页批量读取图片，页数很多时会产生额外 token 与耗时。
- 不支持并行出图（按需求严格串行）。
- 换画风会让立绘、提示词与画面全部失效，需要重跑。
- 长剧本按“一个单元一个项目”组织；`next-unit` 会把上一单元的 `bible.json` 复制为 `bible.previous.json` 并带上立绘，导演会优先复用已有角色，但跨章节角色合并仍是尽力而为。
- Web 预览压缩只处理 PNG；direct 模式导入的 JPEG/WebP 原图直接返回，不做重编码。
