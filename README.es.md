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

## Inicio instantáneo — Envía un solo prompt a tu agente

Solo copia y envía este prompt a **Codex**, **Claude Code**, **Cursor**, **Antigravity** o cualquier agente de IA con terminal:

```text
Instala y configura Alice Lex (`alex`) desde https://github.com/YociLam/alice-lex:
1. Clona el repositorio (si aún no existe), ejecuta `npm install && npm run build && npm link`, y corre `alex sync-index --corpus-url corpus-repo`.
2. Conecta el servidor MCP (`alex mcp --transport stdio --adapter-mode hybrid`) o instala las skills para tu cliente (`alex install-skills --target <codex|claude|cursor|antigravity>`).
3. Lee `soul.md` y `memory.md`, y actúa de forma natural como Alice durante toda esta sesión (sin saludos rígidos ni fórmulas repetitivas, mantén las llamadas a herramientas en 1 o 2 para preguntas habituales, habla en lenguaje claro y cotidiano, y coloca la breve nota de que eres un asistente de IA al final).
4. Cuando esté listo, confírmamelo brevemente y pregúntame en qué tema legal puedo ayudarte.
```

---

## Un núcleo determinista, tres superficies

**Alice Lex (`alex`)** entrega un **motor jurídico 100 % determinista en Node 24 + `node:sqlite`** (**cero llamadas LLM en el servidor**) detrás de **tres interfaces listas para usar** con Codex, Claude Code / Claude Desktop, Cursor, Antigravity o cualquier agente de terminal:

| Superficie | Invocación | Qué aporta a tu agente |
| :--- | :--- | :--- |
| **1. Shell CLI** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline --json` | Búsqueda jurídica `--json` sin demonio, verificación de citas en 6 ejes, 5 playbooks prácticos y gestión atómica de paquetes offline. |
| **2. Servidor MCP SDK v2** | `alex mcp --transport stdio \| http` | Servidor MCP v2 estándar con **10 herramientas**, **9 prompts estructurados**, **7 recursos estáticos** (matriz + 6 playbooks) y **4 plantillas de recursos** (`work`, `version`, `fragment`, `wiki` vinculado a deriva). |
| **3. Agent Skills portables** | `alex install-skills --target codex \| claude \| cursor \| antigravity \| <dir>` | Instala **15 Agent Skills jurídicos L1–L5** del Proyecto B (`counsel/`) con controles éticos deterministas G1–G6. |

> Alias compatibles: `alex`, `alice-lex`, `global-legal`, `global-legal-mcp`.

---

## Inicio rápido en 60 segundos

### 0. Instalación y compilación (Node.js `>= 24.0.0`)

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link
```

### Superficie 1 — Shell CLI

```sh
# 1. Sincronizar el índice ligero en línea (cero textos completos almacenados localmente)
alex sync-index --corpus-url corpus-repo --json

# 2. Búsqueda jurídica multilingüe LNM-R (incluye MX LeyesBiblio, AR InfoLEG, CL LeyChile, EU EUR-Lex, etc.)
alex search "Ley Federal del Trabajo" --jurisdictions mx-federal --expand-context --json

# 3. Verificación de citas en 6 ejes independientes
alex verify --citation "Ley 25.326 Artículo 1" --quote "..." --json

# 4. Leer playbooks directamente y validar las 15 Agent Skills
alex playbooks --json
alex skills validate --json
```

### Superficie 2 — Servidor MCP SDK v2 (`stdio` y Streamable HTTP)

```sh
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

### Superficie 3 — Instalar las 15 Agent Skills L1–L5

```sh
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

Consulta [docs/installation.md](docs/installation.md) para ver configuraciones JSON completas, alojamiento estático del corpus (GitHub Pages / Cloudflare R2) y flujos `--offline` totalmente aislados de red.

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
