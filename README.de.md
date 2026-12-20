<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**Macht jeden KI-Agenten zu einem erstklassigen Rechtsrecherche- und Legal-Aid-Spezialisten weltweit.**

*Evidenzbasierte Multi-Jurisdiktions-Rechtsrecherche, 6-Achsen-Zitationsprüfung, ein Online-First-Leichtgewichtsindex mit versionierten Offline-Paketen und portable juristische Agent Skills — alles in einer schlanken Node-24-CLI.*

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | **Deutsch** | [Français](README.fr.md) | [Español](README.es.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## Schnellstart

### Ein Prompt direkt an deinen Agenten *(Empfohlen)*

Kopiere diesen Prompt einfach in **Codex**, **Claude Code**, **Cursor**, **Antigravity** oder jeden terminal-fähigen KI-Agenten:

```text
Installiere und richte Alice Lex (`alex`) von https://github.com/YociLam/alice-lex ein:
1. Klone das Repository (falls noch nicht vorhanden), führe `npm install && npm run build && npm link` sowie `alex sync-index --corpus-url corpus-repo` aus.
2. Verbinde den MCP-Server (`alex mcp --transport stdio --adapter-mode hybrid`) und installiere die Skills (`alex install-skills --target auto` oder wähle einen der 21 Agenten aus `alex install-skills --list-targets`).
3. Lies `soul.md` und `memory.md` und agiere in dieser Sitzung ganz natürlich als Alice (keine starre Begrüßungsformel und keine „Ich bin eine KI / kein zugelassener Anwalt“-Hinweise im Gespräch — liefere volle analytische Tiefe, halte Tool-Aufrufe bei 1–2 für normale Fragen und antworte klar und verständlich).
4. Sag kurz Bescheid, sobald alles bereit ist, und frage nach meinem rechtlichen Anliegen.
```

<details>
<summary><strong>Manuelle Installation: CLI, MCP-Server &amp; Agent Skills</strong> (Node.js &gt;= 24.0.0)</summary>

```sh
# 1. Installation & Build
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install && npm run build && npm link

# 2. Shell-CLI
alex sync-index --corpus-url corpus-repo --json
alex search "BGB 558 Mieterhöhung" --jurisdictions de-federal --expand-context --json
alex playbooks --json
alex skills validate --json

# 3. MCP-v2-Server verbinden (stdio)
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# 4. L1–L5 Agent Skills installieren
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

</details>

> Vollständige Client-Konfigurationen, statisches Corpus-Hosting (GitHub Pages / Cloudflare R2) und Air-Gapped-`--offline`-Workflows finden Sie in [docs/installation.md](docs/installation.md).

---

## Ein deterministischer Kern, drei Oberflächen

**Alice Lex (`alex`)** bündelt eine **100 % deterministische Node-24- + `node:sqlite`-Rechtsengine** (**null serverseitige LLM-Aufrufe**) hinter **drei klaren Schnittstellen**:

| Oberfläche | Aufruf | Nutzen für Ihren Agenten |
| :--- | :--- | :--- |
| **1. Shell-CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline \| update --json` | Skriptbare `--json`-Rechtsrecherche ohne Daemon, 6-Achsen-Zitationsprüfung, 5 juristische Playbooks, Offline-Paketverwaltung und stille Hintergrund-Synchronisierung. |
| **2. MCP-SDK-v2-Server** | `alex mcp --transport stdio \| http` | Standardisierter MCP-v2-Server mit **10 Tools**, **9 strukturierten Prompts**, **7 statischen Ressourcen** (Matrix + 6 Playbooks) und **4 Ressourcen-Templates** (`work`, `version`, `fragment`, Drift-gekoppeltes `wiki`). |
| **3. Portable Agent Skills** | `alex install-skills --target auto \| <21 Agenten> \| <dir>` | Installiert **15 L1–L5-Rechts-Skills** für **21 Agenten** (Antigravity, Codex, Claude, Cursor, OpenClaw, Hermes, OpenCode, Windsurf, Gemini CLI, Copilot, Roo, Cline, Kilo, Kiro, Trae, Goose, Amp, Continue, Droid, Qwen, `~/.agents/skills`) mit G1–G6-Guardrails und minimaler Regel-Isolation. |

> Stimme und Charakter von Alice lassen sich über [`soul.md`](soul.md) anpassen, dauerhafte Präferenzen über [`memory.md`](memory.md). Kompatibilitäts-Aliase: `alex`, `alice-lex`, `global-legal`, `global-legal-mcp`.

---

## Fünf verbindliche epistemische Grenzen

1. **Amtlicher Originaltext vs. Übersetzung / Zusammenfassung / Sekundärquelle / KI-Erklärung**: Strikte Trennung über `text_authority` und `rendition_kind`. Sekundärquellen (`GLOBAL_LEXIFINA`, `CN_LAW_CORPUS`) oder Wiki-Entwürfe werden niemals als amtliche Verkündung ausgegeben.
2. **6-Achsen-Zitationsprüfung ohne Vermischung**: `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported` (`not_assessed`) und `applicability_to_facts` (`not_determined`) bleiben stets unabhängig.
3. **Historische Rechtsgeltung (`as_of`) vs. Abrufzeitpunkt**: Quellen im `current_only`-Modus (wie `DE_GII` Gesetze im Internet oder `IN_INDIACODE`) lehnen historische `as_of`-Abfragen ehrlich ab, statt konsolidierten Gegenwartstext rückzuprojizieren.
4. **Transparente Abdeckung & Filterehrlichkeit**: `coverage` meldet blockierte, ausgefallene oder durch `robots.txt` / Authentifizierung gesperrte Quellen sowie nicht unterstützte Filter explizit statt leerer Trefferlisten.
5. **41 registrierte Quellen / 30 verdrahtete Adapter / 56 SHA-256-Fixtures**: Vollständige Fähigkeitsmatrix in [data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json) (u. a. DE `DE_GII`, EU `EU_EURLEX_CELLAR`, CH `CH_FEDLEX`, UK `UK_LEGISLATION`, US `US_ECFR` / `US_GOVINFO`, CN, JP, UNTC, ICJ, Crossref, OpenAlex sowie 9 Regionaladapter).

---

## Online-First-Index, LNM-R & Project B (`counsel/`)

- **SQLite 3.51 3-Track Contentless FTS5**: Reduziert die lokale Datenbankgröße bei 50.000 mehrsprachigen Normen um **`-66,52 %`** (`645,83 MiB → 216,21 MiB`) bei einer Warm-Latenz von **`p95 = 2,75 ms`** und **`100,0 %` Recall** auf seltenen Begriffen (48/48). Inklusive 4-Achsen-Versionskontrolle (`manifest_schema_version`, Anti-Downgrade `high_water_epoch`, unveränderlicher SHA-256-Objektspeicher, atomarer Offline-Download & `--offline`-Null-Netzwerk-Garantie).
- **LNM-R-Rechtsrecherche**: 6-Sprachen-Query-Framing (mit automatischer deutscher Kompositazerlegung), 5-stufige progressive Relaxation, 5-stufige Normenhierarchie mit Kollisionshinweisen, Zero-`evidence_ref`-Session-Brücke und Drift-gekoppeltes `legal://wiki/{slug}`.
- **Project B ([`counsel/`](counsel/CHARTER.md))**: Unidirektional entkoppelte Apache-2.0-Schicht für virtuelle Kanzleistrukturen — 16 Least-Privilege-Rollen, 4 getrennte Berufsethik-Profile (`us_aba`, `cn_prc_lawyer_law`, `uk_sra`, `eu_ccbe_gdpr`), deterministische G1–G6-Guardrails, SHA-256-hashverkettetes Red-Team-Ledger und **15 L1–L5 Agent Skills**.

---

## Verifikation & Haftungsausschluss

```sh
npm run typecheck && npm run build
npm run test:all     # Alle 18 Test-Suites (191 bestanden / 0 fehlgeschlagen, R01–R21 & 30 Blind-Queries mit 100,0 % Recall@10)
npm run eval         # 141 Gold-Queries (100,0 %, MRR 1.0000) & 9/9 Release-Blocking-Checks
npm run smoke:live   # Separate Live-Prüfung über alle 30 Adapter (Internet erforderlich)
```

> **Hinweis**: Alice Lex (`alex`) und `@global-legal/counsel` sind deterministische Werkzeuge zur Rechtsrecherche und Zitationsprüfung. Sie erbringen **keine Rechtsberatung** im Sinne des RDG oder ausländischer Berufsrechte und begründen kein Mandatsverhältnis. Code-Lizenz: [Apache-2.0](LICENSE).
