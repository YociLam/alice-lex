<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**あらゆる AI エージェントを、最上級の法律相談・グローバル法令リサーチの専門家へ。**

*根拠重視の多法域法令検索、6軸引用・条文検証、オンライン優先の軽量インデックス、ポータブルな法務 Agent Skills を 1 つの軽量な Node 24 CLI に凝縮。*

[English](README.md) | [简体中文](README.zh-CN.md) | **日本語** | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## ワンプロンプト起動 —— そのままエージェントに送るだけ

以下のプロンプトを **Codex**、**Claude Code**、**Cursor**、**Antigravity** などのエージェントにそのまま送るだけでセットアップが完了します：

```text
https://github.com/YociLam/alice-lex から Alice Lex（`alex`）をインストールしてセットアップしてください：
1. リポジトリをクローンし（既存の場合はそのまま利用）、`npm install && npm run build && npm link` と `alex sync-index --corpus-url corpus-repo` を実行してください。
2. 利用中の環境に合わせて MCP（`alex mcp --transport stdio --adapter-mode hybrid`）を接続するか、スキル（`alex install-skills --target <codex|claude|cursor|antigravity>`）を導入してください。
3. `soul.md` と `memory.md` を読み込み、このセッション中は自然に Alice として対話してください（定型の挨拶は不要、通常の質問はツール呼び出しを 1〜2 回に抑えて素早く分かりやすく回答し、AI アシスタントとしての簡潔な注意書きは最後に添えてください）。
4. 準備ができたら短く知らせて、法律の相談を受け付けてください。
```

---

## 1 つの決定論的コア、3 つのインターフェース

**Alice Lex (`alex`)** は、**サーバーサイド LLM 呼び出しゼロ**の決定論的 Node 24 + `node:sqlite` エンジンを、Codex、Claude Code / Claude Desktop、Cursor、Antigravity、あらゆるターミナル対応エージェントからすぐ使える **3 つのインターフェース** として提供します。

| サーフェス | 呼び出し例 | エージェントに付与される機能 |
| :--- | :--- | :--- |
| **1. Shell CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline --json` | デーモン不要で構造化 `--json` 法令検索、6軸引用検証、5種のリーガルプレイブック参照、バージョン管理付きオフラインパック操作が可能。 |
| **2. MCP SDK v2 Server** | `alex mcp --transport stdio \| http` | 標準 MCP v2 サーバーとして **10 ツール**、**9 プロンプト**、**7 静的リソース**（能力マトリクス＋6プレイブック）、**4 リソーステンプレート**（`work` / `version` / `fragment` / ドリフト連動 `wiki`）を公開。 |
| **3. ポータブル Agent Skills** | `alex install-skills --target codex \| claude \| cursor \| antigravity \| <dir>` | Project B（`counsel/`）の **L1–L5 実装済み 15 種の法務 Agent Skills** と G1–G6 倫理ガードレールをワンコマンドで導入。 |

> 互換エイリアス：`alex`、`alice-lex`、`global-legal`、`global-legal-mcp`。

---

## 60 秒クイックスタート

### 0. インストールとビルド（Node.js `>= 24.0.0`）

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link
```

### サーフェス 1 — Shell CLI

```sh
# 1. オンライン軽量インデックスを同期（本文ゼロ格納）
alex sync-index --corpus-url corpus-repo --json

# 2. 多言語 LNM-R 法令検索（日本の e-Gov 法令 API v2 等の多法域に対応）
alex search "日本国憲法 戦争の放棄" --jurisdictions jp-national --expand-context --json

# 3. 6 軸引用・逐語検証（各軸を独立出力し、根拠の飛躍を防止）
alex verify --citation "《中华人民共和国民法典》第一千零三十二条" --quote "自然人享有隐私权。" --as-of 2024-06-01 --json

# 4. プレイブック参照および 15 スキルの検証
alex playbooks --json
alex skills validate --json
```

### サーフェス 2 — MCP SDK v2（`stdio` / Streamable HTTP）

```sh
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

### サーフェス 3 — Agent Skills の導入

```sh
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

詳細な設定スニペット、GitHub Pages / Cloudflare R2 での静的コーパス運用、完全エアギャップ `--offline` 手順は [docs/installation.md](docs/installation.md) を参照してください。

---

## 5 つの法的認識論（Epistemic）原則

1. **公式正文 vs 翻訳・要約・二次転記・AI 生成解説の厳格分離**：`authoritative_text`、`translation`、`secondary_transcription`、`generated_explanation` 等を明示ラベル化し、二次ソース（`GLOBAL_LEXIFINA`、`CN_LAW_CORPUS`）を公式正文として誤認させません。
2. **6 軸引用検証の非統合（Non-Collapse）**：`citation_resolved`、`quotation_matches_recorded_text`、`version_resolved_for_requested_date`、`source_authenticity_checked`、`proposition_supported`（既定 `not_assessed`）、`applicability_to_facts`（既定 `not_determined`）を独立して返します。
3. **時点法（`as_of`）と観測時刻の分離**：公布日・施行日・失効日と取得日時を別管理し、`current_only` ソース（`DE_GII`、`IN_INDIACODE` 等）では過去時点の推測を誠実に拒否します。
4. **未取得・ブロック・非対応フィルタの可視化**：`coverage` フィールドに `sources_not_searched` や `filters_unsupported` を明示し、通信障害や `robots.txt` 制限を「該当条文なし」と混同させません。
5. **登録ソースと検証済みコーパスの区別**：[source_capability_matrix.json](data/registry/source_capability_matrix.json) に **41 ソース**（実装済み **30 アダプタ**・SHA-256 検証済み **56 フィクスチャ**）の取得可否・履歴モード・権利条件を独立記録しています（日本の `JP_EGOV` e-Gov 法令 API v2 による現行・改正前・未施行条文の分離を含む）。

---

## オンライン優先軽量インデックス & LNM-R 検索 & Project B (`counsel/`)

- **SQLite 3.51 3 トラック Contentless FTS5**：CJK バイグラム（日・中・韓）、Porter 語幹、厳密一致（独語複合語・条番号）の 3 系統インデックスにより、50,000 条規模で **DB 容量 `-66.52%`**・**ウォーム検索 `p95 = 2.75 ms`**・希少語再現率 **`100.0%`（48/48）** を達成。4 軸バージョン統治（`manifest_schema_version`、`high_water_epoch` ダウングレード防止、純粋テキスト SHA-256 コンテンツアドレッシング、法的効力期間）と `--offline` 完全ゼロ通信モードを備えます。
- **LNM-R 多層規範検索**：6 言語クエリフレーミング、5 段階緩和検索、規範階層・抵触アラート、ゼロ `evidence_ref` セッション証拠ブリッジ、7 種トリガー連動のドリフト検知 Wiki（`legal://wiki/{slug}`）を統合。
- **Project B（[`counsel/`](counsel/CHARTER.md)）**：`src/` から完全単方向分離された任意の Apache-2.0 バーチャル法律事務所フレームワーク。16 の最小権限ロール、4 法域独立倫理プロファイル（`us_aba` / `cn_prc_lawyer_law` / `uk_sra` / `eu_ccbe_gdpr`）、G1–G6 ソフトウェアガードレール、SHA-256 ハッシュ連鎖 Red-Team 台帳、および L1–L5 の **15 Agent Skills** を収録。

---

## 検証コマンドと免責事項

```sh
npm run typecheck && npm run build
npm run test:all     # 全 18 テストスイート（191 pass / 0 fail、R01–R21 & 30 未知ドメイン盲検 100.0% Recall@10）
npm run eval         # 141 ゴールドクエリ（100.0%・MRR 1.0000）& 9/9 リリースブロッカー検査
npm run smoke:live   # 全 30 アダプタの独立ライブ疎通確認（要インターネット）
```

> **免責事項**：本プロジェクトは決定論的な法令検索・引用検証・法務ワークフロー支援ツールであり、**弁護士法その他の法令に基づく法律助言や代理業務を提供するものではありません**。正式な法的判断にあたっては必ず管轄法域の有資格弁護士および公式官報をご参照ください。コードは [Apache-2.0](LICENSE) ライセンスで提供されます。
