<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**让任意 AI Agent 装上即可成为你的全球法律研究与法律援助助手。**

*循证多法域检索、6 轴引文与原话核验、在线优先轻量索引与可移植法律 Agent Skills —— 一套轻盈好用的 Node 24 CLI 工具。*

[English](README.md) | **简体中文** | [日本語](README.ja.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## 一句话启动 —— 直接把下面这段 Prompt 发给你的 Agent

把这段提示词直接发给 **Codex**、**Claude Code**、**Cursor**、**Antigravity** 或任意能执行命令的 AI Agent 即可一键装好并开聊：

```text
请帮我安装并启用 Alice Lex（https://github.com/YociLam/alice-lex）：
1. 克隆仓库（如本地已有则直接进入），执行 `npm install && npm run build && npm link`，并运行 `alex sync-index --corpus-url corpus-repo` 同步轻量索引；
2. 按你当前的客户端接入 MCP（`alex mcp --transport stdio --adapter-mode hybrid`）或安装技能（`alex install-skills --target <codex|claude|cursor|antigravity>`）；
3. 读取 `soul.md` 和 `memory.md`，在接下来的对话中自然以 Alice 的身份与我沟通（不需要死板的固定开场白，平时检索尽量控制在 1–2 次工具调用内快速给出结论，内核严谨、对外说人话，必要提醒放在最后即可）；
4. 装好后简短告诉我一声，直接开始帮我处理法律问题。
```

---

## 一核心、三界面

**Alice Lex (`alex`)** 将**一套 100% 确定性的 Node 24 + `node:sqlite` 法律检索引擎**（**零服务端 LLM 调用**）封装为三个开箱即用的接入面，无缝融入 Codex、Claude Code / Claude Desktop、Cursor、Antigravity 或任意支持命令行的 AI Agent：

| 界面 | 调用方式 | 为 Agent 赋予的核心能力 |
| :--- | :--- | :--- |
| **1. Shell CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline --json` | 零常驻进程、脚本化 `--json` 多法域法律检索、6 轴引文/原话核验、5 套合伙人级/法援实践手册直读，以及版本化离线包管理。 |
| **2. MCP SDK v2 Server** | `alex mcp --transport stdio \| http` | 标准 MCP v2 协议，暴露 **10 个确定性工具**、**9 个结构化提示词**、**7 个静态资源**（能力矩阵 + 6 套 `legal://playbooks/*` 手册）与 **4 个资源模板**（`work`、`version`、`fragment`、漂移联动 `wiki`）。 |
| **3. 可移植 Agent Skills** | `alex install-skills --target codex \| claude \| cursor \| antigravity \| <dir>` | 一键安装 Project B（`counsel/`）**15 项已实现 L1–L5 法律 Agent Skills**（每项含 `SKILL.md` + `references/` + `templates/` + `checklists/` + `evals/`），内置 G1–G6 法律伦理硬护栏。 |

> 兼容命令别名：`alex`、`alice-lex`、`global-legal`、`global-legal-mcp`。
>
> **自称 Alice（`soul.md` 与 `memory.md`）**：通过 `alex mcp` 或 `alex install-skills` 安装接入后，宿主 Agent 会自然自称为 **Alice**——内核严谨循证、对外说人话不晦涩（尤其在法律援助场景中绝不向用户倾倒晦涩术语与冰冷代码标签）。Alice 的性格与沟通原则维护在 [`soul.md`](soul.md)，跨会话记忆与用户偏好维护在 [`memory.md`](memory.md)（严格不存放密钥与敏感证件号）。

---

## 三界面 60 秒快速上手

### 0. 克隆、构建与链接 `alex`

需要 **Node.js `>= 24.0.0`**（原生使用内置 `node:sqlite`、`node:test`、`node:crypto` 与 `fetch`）。

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link   # 注册 `alex`、`alice-lex`、`global-legal`、`global-legal-mcp` 到 PATH
```

### 界面 1 — 任意终端 Agent（Codex / Claude Code / Gemini / Shell）

```sh
# 1. 同步在线轻量索引（本地零正文占用）
alex sync-index --corpus-url corpus-repo --json

# 2. 多语言 LNM-R 法律检索（支持结构化上下条扩展）
alex search "民法典 隐私权" --jurisdictions cn-mainland --expand-context --json

# 3. 精确锚点获取原文及 SHA-256 快照收据
alex fetch --work-id work_4bdf92373b0a921b69ac --anchor "第一千零三十二条" --json

# 4. 6 轴引文与原话逐字核验（6 轴严格独立，永不塌缩）
alex verify \
  --citation "《中华人民共和国民法典》第一千零三十二条" \
  --quote "自然人享有隐私权。" \
  --as-of 2024-06-01 \
  --json

# 5. 无需启动 MCP 即可直读律所/法援实践手册，或校验 15 项 Skills
alex playbooks --json
alex skills list --json
alex skills validate --json
```

### 界面 2 — MCP SDK v2 服务端（`stdio` 与 Streamable HTTP）

```sh
# Antigravity CLI
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# Codex CLI
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# Claude Code
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# Streamable HTTP（支持常量时间 Bearer Token 鉴权与 Host/Origin 校验）
LEGAL_MCP_HTTP_TOKEN="$(openssl rand -hex 32)" alex mcp --transport http --host 127.0.0.1 --port 3333
```

### 界面 3 — 将 15 项 L1–L5 律所 Agent Skills 安装到目标 Agent

```sh
# 先预览不落盘
alex install-skills --target codex --dry-run

# 安装到指定 Agent（codex | claude | cursor | antigravity | <自定义目录>）
alex install-skills --target codex
alex install-skills --target claude
alex install-skills --target cursor
alex install-skills --target antigravity
```

完整客户端 JSON 配置（Claude Desktop、Cursor、Codex、Antigravity）、静态语料托管（GitHub Pages / Cloudflare R2）、`--offline` 零外网模式与可选 API 密钥说明见 [docs/installation.md](docs/installation.md)。

---

## 五大法律认识论硬边界

Alice Lex 的每个工具、Schema、Playbook 与 Prompt 均严格守护五条底线：

1. **权威原文 vs 译文 / 摘要 / 二次转抄 / 生成解释**：严格区分 `authoritative_text`、`publisher_summary`、`translation`、`secondary_transcription`、`practice_playbook_non_authoritative` 与 `generated_explanation`，绝不将二次来源（如 `CN_LAW_CORPUS`、`GLOBAL_LEXIFINA`）或 AI Wiki 静默包装成官方权威法条。
2. **有效引文 vs 法律主张成立（6 轴永不塌缩）**：`legal_verify_citations` 独立输出 6 个轴：`citation_resolved`、`quotation_matches_recorded_text`、`version_resolved_for_requested_date`、`source_authenticity_checked`、`proposition_supported`（默认 `not_assessed`）与 `applicability_to_facts`（默认 `not_determined`）。
3. **特定历史时点有效（`as_of`）vs 具体争议适用法**：严格分离“法律时间轴”（颁布/公布/施行/失效日）与“观测采集时间轴”；对 `current_only` 数据源（如 `DE_GII`、`IN_INDIACODE`）诚实拒绝倒推历史版本，绝不拿现行文本冒充历史条文。
4. **数据源不可用 / 阻塞 / 不支持的过滤条件 vs 无检索结果**：所有检索均返回结构化 `coverage`（已检索源、未检索源、部分结果标记与未支持过滤项），绝不静默丢弃过滤器或将超时/限流伪装成“查无此法”。
5. **已登记数据源 vs 经实测核验语料**：[data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json) 为 **41 个数据源**（含 **30 个已接入适配器**与 **56 份 SHA-256 校验夹具**）记录独立能力维度、生命周期状态与合规闸门，受限源严格遵守 `robots.txt` / 认证门禁（`0` 次未授权请求）。

---

## 在线优先轻量索引 + 4 轴版本离线包

详见架构文档 [docs/architecture/online-corpus-and-lightweight-index.md](docs/architecture/online-corpus-and-lightweight-index.md)：

- **SQLite 3.51 3 轨无内容 FTS5**：`fts_cjk_bigram`（CJK/假名/韩文二元组）、`fts_latin_porter`（词干）与 `fts_latin_exact`（精确德语复合词及条款号如 `45 CFR 164.520`），绑定显式 `fts_docmap` 确保 `DELETE + VACUUM` 后 DocID 稳定。50,000 条多语种压测实现 **体积缩减 `-66.52%`**（`645.83 MiB → 216.21 MiB`）、**暖查询 `p95 = 2.75 ms`**、冷启动 `6.54 ms`、生僻词召回率 **`100.0%`（48/48）**。
- **4 轴版本治理与滚动更新免疫**：独立管理协议 Schema 版本、单调递增 `corpus_epoch` / `high_water_epoch`（防降级与同 epoch 冲突检测 + SHA-256 / 可选 Ed25519 验签）、纯文本内容寻址对象 `objects/sha256/<prefix2>/<sha256>.json` 与法律时效轴。
- **按需原子下载离线包 & 严格 `--offline`**：静态语料仓 `corpus-repo/`（20 个法域包、1,427 索引片段）可直接托管到 GitHub Pages / Cloudflare R2；`alex download` 全量校验后原子提交、损坏自动回滚；`alex prune-offline --vacuum` 清理正文同时完整保留本地 FTS5 检索；`--offline` 硬阻断一切外网与 DNS 请求。

---

## LNM-R 法律检索引擎与 Project B 虚拟律所体系（`counsel/`）

- **LNM-R 法律多级规范检索**（[架构文档](docs/architecture/law-firm-playbooks-and-ergonomics.md)）：支持 6 语种（`zh-Hans` / `en` / `de` / `fr` / `es` / `ja`）查询框架化、5 级渐进退避检索、5 级规范效力分层与冲突协调提示、4 层零 `evidence_ref` 实时会话证据桥接，以及 7 类触发器联动的 `legal://wiki/{slug}` 过期正文自动抑制。
- **Project B（[`counsel/`](counsel/CHARTER.md)）**：面向顶级国际律所工作流与公共法律援助的可选 Apache-2.0 洁净室层（与 `src/` 保持严格零静态导入单向解耦），包含：
  - **16 个最小权限虚拟律所角色**（Tier 0–3 动态按需编组 + R4/R5/R6 防膨胀硬刹车）；
  - **4 套严格分离的法域伦理配置**（`us_aba`、`cn_prc_lawyer_law`、`uk_sra`、`eu_ccbe_gdpr`），跨境案件自动取最严底线；
  - **G1–G6 不可绕过软件护栏**（利益冲突、1:1 `private:matter-<id>` 隔离、Privacy Tier 1–5、HITL `scope_hash` 人工审批、防冒充执业律师、正式意见 6 字段披露头）与 **SHA-256 哈希链 Red-Team 账本**；
  - **15 项已实现 L1–L5 Agent Skills**（涵盖客户访谈、冲突筛查、期限管理、法条研究、引文核验、合同审查、法律意见起草、公民法律援助分诊、对方律师/法官视角对抗审查、证据充分性审计、伦理 QA 终审与高管决策备忘录）。

---

## 覆盖范围与测试基准摘要

- **41 源 / 30 适配器**：覆盖中国大陆（7）、英/欧/美/德/日/瑞/法/联合国条约/国际法院/Crossref/OpenAlex/Lexifina（14）、澳/印/巴/智/韩/墨/阿/以/尼（9）；完整逐源矩阵与合规限制见英文主文档 [README.md](README.md) 及 [source_capability_matrix.json](data/registry/source_capability_matrix.json)。
- **一键验证命令**：
  - `npm run typecheck && npm run build` — 全仓严格类型检查与 ESM 构建；
  - `npm run test:all` — 全部 **18 个测试文件（191 通过 / 0 失败）** + `validate:counsel`（16 角色 + 15 技能），包含 **`R01`–`R21` 真实世界端到端验收**与 **`SUP-G1` 30 条零 ConceptPack 未见领域盲测（`100.0%` Recall@10）**；
  - `npm run eval` — **141 条黄金查询（`100.0%` 通过、`MRR = 1.0000`）+ `9/9` 发布阻断门禁**；
  - `npm run bench:index` — 50,000 条多语种 FTS5 压测；
  - `npm run smoke:live` — 独立标记的 30 适配器实网 Smoke 探测（需联网，与离线夹具严格分离）。

---

## 诚实边界与免责声明

- **不构成执业法律意见**：Alice Lex (`alex`) 与 `@global-legal/counsel` 为确定性法律检索、引文核验与分析辅助工具，**不提供持牌法律执业建议**，**不建立律师-客户委托关系**，不能替代适用法域内的执业律师。
- **不宣称“零幻觉”或“全球全覆盖”**：确定性测试证明的是已覆盖语料上的检索与核验纪律；Axes 5（主张成立）与 Axis 6（事实适用）有意保留给专业人士判断；二次参考源与 `current_only` 源在正式引用前必须核对官方公报原文。
- **许可证**：代码、Schema 与原创文档采用 [Apache-2.0](LICENSE) 开源；各适配器检索到的官方法规、判例与学术元数据仍受各自原发布机构的版权、公有领域或开源数据协议约束。
