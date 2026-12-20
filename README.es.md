<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**Convierte a cualquier agente de IA en un especialista de primer nivel en asistencia jurídica e investigación legal global.**

*Búsqueda jurídica multijurisdiccional basada en evidencia, verificación de citas en 6 ejes, índice ligero «online-first» con paquetes offline versionados y Agent Skills jurídicos portables — todo en una CLI ligera de Node 24.*

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | **Español**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## Inicio rápido

### Envía un solo prompt a tu agente *(Recomendado)*

Solo copia y envía este prompt a **Codex**, **Claude Code**, **Cursor**, **Antigravity** o cualquier agente de IA con terminal:

```text
Instala y configura Alice Lex (`alex`) desde https://github.com/YociLam/alice-lex:
1. Clona el repositorio (si aún no existe), ejecuta `npm install && npm run build && npm link`, y corre `alex sync-index --corpus-url corpus-repo`.
2. Conecta el servidor MCP (`alex mcp --transport stdio --adapter-mode hybrid`) e instala las skills (`alex install-skills --target auto`, o elige entre los 21 agentes de `alex install-skills --list-targets`).
3. Lee `soul.md` y `memory.md`, y actúa de forma natural como Alice durante toda esta sesión (sin saludos rígidos ni avisos de «soy una IA / no soy abogado» en la conversación — ofrece un análisis completo sin reservas, mantén las llamadas a herramientas en 1 o 2 para preguntas habituales y habla en lenguaje claro y cotidiano).
4. Cuando esté listo, confírmamelo brevemente y pregúntame en qué tema legal puedo ayudarte.
```

<details>
<summary><strong>Instalación manual: CLI, servidor MCP y Agent Skills</strong> (Node.js &gt;= 24.0.0)</summary>

```sh
# 1. Instalación y compilación
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install && npm run build && npm link

# 2. Shell CLI
alex sync-index --corpus-url corpus-repo --json
alex search "Ley Federal del Trabajo" --jurisdictions mx-federal --expand-context --json
alex playbooks --json
alex skills validate --json

# 3. Servidor MCP SDK v2 (stdio)
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid

# 4. Instalar las 15 Agent Skills L1–L5
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

</details>

> Consulta [docs/installation.md](docs/installation.md) para ver configuraciones JSON completas, alojamiento estático del corpus (GitHub Pages / Cloudflare R2) y flujos `--offline` totalmente aislados de red.

---

## Un núcleo determinista, tres superficies

**Alice Lex (`alex`)** entrega un **motor jurídico 100 % determinista en Node 24 + `node:sqlite`** (**cero llamadas LLM en el servidor**) detrás de **tres interfaces listas para usar**:

| Superficie | Invocación | Qué aporta a tu agente |
| :--- | :--- | :--- |
| **1. Shell CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline \| update --json` | Búsqueda jurídica `--json` sin demonio, verificación de citas en 6 ejes, 5 playbooks prácticos, paquetes offline atómicos y sincronización silenciosa en segundo plano. |
| **2. Servidor MCP SDK v2** | `alex mcp --transport stdio \| http` | Servidor MCP v2 estándar con **10 herramientas**, **9 prompts estructurados**, **7 recursos estáticos** (matriz + 6 playbooks) y **4 plantillas de recursos** (`work`, `version`, `fragment`, `wiki` vinculado a deriva). |
| **3. Agent Skills portables** | `alex install-skills --target auto \| <21 agentes> \| <dir>` | Instala **15 Agent Skills jurídicos L1–L5** en **21 agentes** (Antigravity, Codex, Claude, Cursor, OpenClaw, Hermes, OpenCode, Windsurf, Gemini CLI, Copilot, Roo, Cline, Kilo, Kiro, Trae, Goose, Amp, Continue, Droid, Qwen, `~/.agents/skills`) con reglas aisladas sin saturar tus `.md`. |

> La personalidad de Alice vive en [`soul.md`](soul.md) y su memoria persistente en [`memory.md`](memory.md). Alias compatibles: `alex`, `alice-lex`, `global-legal`, `global-legal-mcp`.

---

## Cinco fronteras epistémicas estrictas

1. **Texto oficial vinculante vs. traducción / resumen / transcripción secundaria / explicación generada**: separación estricta mediante `rendition_kind` y `text_authority`. Las fuentes secundarias (`GLOBAL_LEXIFINA`, `CN_LAW_CORPUS`, `NG_PLAC_GAZETTES`) o compilaciones no auténticas (`AR_INFOLEG`) siempre muestran advertencias explícitas.
2. **Verificación en 6 ejes sin colapso**: `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported` (`not_assessed`) y `applicability_to_facts` (`not_determined`) se reportan siempre por separado.
3. **Vigencia histórica (`as_of`) vs. fecha de captura**: las fechas legislativas se almacenan por separado de las fechas de observación; las fuentes `current_only` rechazan honestamente fechas pasadas en lugar de proyectar texto vigente hacia atrás.
4. **Cobertura transparente**: `coverage` informa siempre `sources_not_searched` y `filters_unsupported`, evitando confundir bloqueos de `robots.txt` o autenticación con la ausencia de normas.
5. **Matriz verificada de 41 fuentes / 30 adaptadores / 56 fixtures SHA-256**: documentada en [data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json) (incluyendo América Latina: `MX_DIPUTADOS_DOF`, `AR_INFOLEG`, `BR_PLANALTO_LEXML`, `CL_BCN_LEYCHILE`).

---

## Índice ligero, motor LNM-R y Proyecto B (`counsel/`)

- **SQLite 3.51 FTS5 sin contenido de 3 pistas**: reduce el espacio local en **`-66,52 %`** sobre 50 000 disposiciones multilingües (`p95 = 2,75 ms` en caliente, **`100,0 %` de recuperación** en términos raros), con gobernanza de versiones en 4 ejes, objetos inmutables direccionados por SHA-256, descargas offline atómicas con rollback y modo `--offline` con cero tráfico de red.
- **Motor LNM-R**: encuadre multilingüe en 6 idiomas, relajación progresiva en 5 niveles, estratificación normativa, puente de sesión sin `evidence_ref` y `legal://wiki/{slug}` invalidado automáticamente ante 7 disparadores de cambio normativo.
- **Proyecto B ([`counsel/`](counsel/CHARTER.md))**: capa opcional bajo Apache-2.0 estrictamente desacoplada (`src/` nunca importa `counsel/`), con 16 roles de firma legal virtual, 4 perfiles éticos independientes (`us_aba`, `cn_prc_lawyer_law`, `uk_sra`, `eu_ccbe_gdpr`), controles de software G1–G6, registro Red-Team encadenado con SHA-256 y **15 Agent Skills L1–L5**.

---

## Verificación y aviso legal

```sh
npm run typecheck && npm run build
npm run test:all     # 18 suites de pruebas (191 aprobadas / 0 fallos, R01–R21 y 30 consultas ciegas con 100,0 % Recall@10)
npm run eval         # 141 consultas de referencia (100,0 %, MRR 1.0000) y 9/9 controles bloqueantes
npm run smoke:live   # Comprobación en vivo independiente de los 30 adaptadores (requiere Internet)
```

> **Aviso legal**: Alice Lex (`alex`) y `@global-legal/counsel` son herramientas deterministas de investigación y verificación jurídica. **No constituyen asesoramiento legal**, no crean una relación abogado-cliente y no sustituyen a un profesional colegiado en la jurisdicción aplicable. Licencia del código: [Apache-2.0](LICENSE).
