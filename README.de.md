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

## Sofortstart — Einen Prompt direkt an deinen Agenten senden

Kopiere diesen Prompt einfach in **Codex**, **Claude Code**, **Cursor**, **Antigravity** oder jeden terminal-fähigen KI-Agenten:

```text
Installiere und richte Alice Lex (`alex`) von https://github.com/YociLam/alice-lex ein:
1. Klone das Repository (falls noch nicht vorhanden), führe `npm install && npm run build && npm link` sowie `alex sync-index --corpus-url corpus-repo` aus.
2. Verbinde den MCP-Server (`alex mcp --transport stdio --adapter-mode hybrid`) oder installiere die Skills für deine Umgebung (`alex install-skills --target <codex|claude|cursor|antigravity>`).
3. Lies `soul.md` und `memory.md` und agiere in dieser Sitzung ganz natürlich als Alice (keine starre Begrüßungsformel, halte Tool-Aufrufe schnell und schlank — 1 bis 2 Aufrufe für normale Fragen — antworte klar und verständlich und setze den kurzen Hinweis, kein zugelassener Anwalt zu sein, sauber ans Ende).
4. Sag kurz Bescheid, sobald alles bereit ist, und frage nach meinem rechtlichen Anliegen.
```

---

## Ein deterministischer Kern, drei Oberflächen

**Alice Lex (`alex`)** bündelt eine **100 % deterministische Node-24- + `node:sqlite`-Rechtsengine** (**null serverseitige LLM-Aufrufe**) hinter **drei klaren Schnittstellen** für Codex, Claude Code / Claude Desktop, Cursor, Antigravity und jeden Terminal-Agenten:

| Oberfläche | Aufruf | Nutzen für Ihren Agenten |
| :--- | :--- | :--- |
| **1. Shell-CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline --json` | Skriptbare `--json`-Rechtsrecherche ohne Daemon, 6-Achsen-Zitationsprüfung, 5 juristische Playbooks und Offline-Paketverwaltung. |
| **2. MCP-SDK-v2-Server** | `alex mcp --transport stdio \| http` | Standardisierter MCP-v2-Server mit **10 Tools**, **9 strukturierten Prompts**, **7 statischen Ressourcen** (Matrix + 6 Playbooks) und **4 Ressourcen-Templates** (`work`, `version`, `fragment`, Drift-gekoppeltes `wiki`). |
| **3. Portable Agent Skills** | `alex install-skills --target codex \| claude \| cursor \| antigravity \| <dir>` | Installiert **15 implementierte L1–L5-Rechts-Skills** aus Project B (`counsel/`) inklusive deterministischer G1–G6-Berufsethik-Guardrails. |

> Kompatibilitäts-Aliase: `alex`, `alice-lex`, `global-legal`, `global-legal-mcp`.

---

## Schnellstart in 60 Sekunden

### 0. Installation & Build (Node.js `>= 24.0.0`)

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link
```

### Oberfläche 1 — Shell-CLI

```sh
# 1. Leichtgewichtigen Online-Index synchronisieren (ohne lokale Volltexte)
alex sync-index --corpus-url corpus-repo --json

# 2. Mehrsprachige LNM-R-Suche (inkl. deutscher Kompositazerlegung, z. B. BGB § 558 Mieterhöhung)
alex search "BGB 558 Mieterhöhung" --jurisdictions de-federal --expand-context --json

# 3. 6-Achsen-Zitations- und Wortlautprüfung (strikt getrennt, ohne Kollabierung)
alex verify --citation "BGB § 558" --quote "..." --json

# 4. Playbooks direkt lesen & 15 Agent Skills prüfen
alex playbooks --json
alex skills validate --json
```

### Oberfläche 2 — MCP-v2-Server (`stdio` & Streamable HTTP)

```sh
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

### Oberfläche 3 — L1–L5 Agent Skills installieren

```sh
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

Vollständige Client-Konfigurationen, statisches Corpus-Hosting (GitHub Pages / Cloudflare R2) und Air-Gapped-`--offline`-Workflows finden Sie in [docs/installation.md](docs/installation.md).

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
