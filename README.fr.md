<div align="center">

<img src="assets/alice-lex-avatar.png" width="180" alt="Alice Lex" />

# Alice Lex (`alex`)

**Transformez n'importe quel agent IA en spécialiste de l'aide juridique et de la recherche juridique mondiale.**

*Recherche juridique multi-juridictions fondée sur les preuves, vérification des citations sur 6 axes, index léger « online-first » avec packs hors-ligne versionnés et Agent Skills juridiques portables — le tout dans une CLI Node 24 légère.*

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [Deutsch](README.de.md) | **Français** | [Español](README.es.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK v2](https://img.shields.io/badge/MCP-SDK%20v2-1f6feb)](https://modelcontextprotocol.io/)
[![SQLite 3.51 FTS5](https://img.shields.io/badge/SQLite-Contentless%203--Track%20FTS5-003B57?logo=sqlite&logoColor=white)](docs/architecture/online-corpus-and-lightweight-index.md)
[![Deterministic](https://img.shields.io/badge/Server--Side%20LLM%20Calls-0%20(100%25%20Deterministic)-0e8a16)](docs/evaluation/baseline-results.md)

</div>

---

## Démarrage instantané — Envoyez un seul prompt à votre agent

Copiez et collez simplement ce prompt dans **Codex**, **Claude Code**, **Cursor**, **Antigravity** ou tout agent IA doté d'un terminal :

```text
Installe et configure Alice Lex (`alex`) depuis https://github.com/YociLam/alice-lex :
1. Clone le dépôt (s'il n'est pas déjà présent), exécute `npm install && npm run build && npm link`, puis `alex sync-index --corpus-url corpus-repo`.
2. Connecte le serveur MCP (`alex mcp --transport stdio --adapter-mode hybrid`) ou installe les skills adaptés à ton environnement (`alex install-skills --target <codex|claude|cursor|antigravity>`).
3. Lis `soul.md` et `memory.md`, puis agis naturellement en tant qu'Alice pendant toute la session (pas de formule d'ouverture figée, limite les appels d'outils à 1 ou 2 pour les questions courantes, explique les choses clairement sans jargon, et place la brève mention non-avocat proprement à la fin).
4. Une fois prêt, confirme brièvement et demande-moi ma question juridique.
```

---

## Un cœur déterministe, trois surfaces

**Alice Lex (`alex`)** réunit un **moteur juridique 100 % déterministe Node 24 + `node:sqlite`** (**zéro appel LLM côté serveur**) derrière **trois interfaces claires** prêtes pour Codex, Claude Code / Claude Desktop, Cursor, Antigravity ou tout agent en ligne de commande :

| Surface | Invocation | Capacités apportées à votre agent |
| :--- | :--- | :--- |
| **1. CLI Shell** | `alex search \| fetch \| resolve \| verify \| playbooks \| skills \| status \| sync-index \| download \| prune-offline --json` | Recherche juridique `--json` sans démon, vérification des citations sur 6 axes, 5 playbooks juridiques et gestion atomique des packs hors-ligne. |
| **2. Serveur MCP SDK v2** | `alex mcp --transport stdio \| http` | Serveur MCP v2 standard exposant **10 outils**, **9 prompts structurés**, **7 ressources statiques** (matrice + 6 playbooks) et **4 modèles de ressources** (`work`, `version`, `fragment`, `wiki` lié à la dérive). |
| **3. Agent Skills portables** | `alex install-skills --target codex \| claude \| cursor \| antigravity \| <dir>` | Installe **15 Agent Skills juridiques L1–L5** issus du Projet B (`counsel/`) avec garde-fous déontologiques G1–G6. |

> Alias compatibles : `alex`, `alice-lex`, `global-legal`, `global-legal-mcp`.

---

## Démarrage rapide en 60 secondes

### 0. Installation et compilation (Node.js `>= 24.0.0`)

```sh
git clone https://github.com/YociLam/alice-lex.git
cd alice-lex
npm install
npm run build
npm link
```

### Surface 1 — CLI Shell

```sh
# 1. Synchroniser l'index léger en ligne (zéro texte intégral stocké localement)
alex sync-index --corpus-url corpus-repo --json

# 2. Recherche juridique multilingue LNM-R (ex. RGPD Art. 17 sur EUR-Lex CELLAR)
alex search "RGPD droit à l'effacement article 17" --jurisdictions eu-union --expand-context --json

# 3. Vérification des citations sur 6 axes indépendants
alex verify --citation "GDPR Article 17" --quote "..." --as-of 2024-06-01 --json

# 4. Consulter les playbooks et valider les 15 Agent Skills
alex playbooks --json
alex skills validate --json
```

### Surface 2 — Serveur MCP SDK v2 (`stdio` & Streamable HTTP)

```sh
agy mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
codex mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
claude mcp add alice-lex -- alex mcp --transport stdio --adapter-mode hybrid
```

### Surface 3 — Installer les 15 Agent Skills L1–L5

```sh
alex install-skills --target codex --dry-run
alex install-skills --target codex
```

Consultez [docs/installation.md](docs/installation.md) pour les configurations JSON détaillées, l'hébergement statique du corpus (GitHub Pages / Cloudflare R2), le mode `--offline` sans réseau et les identifiants optionnels (dont PISTE OAuth2 pour `FR_LEGIFRANCE`).

---

## Cinq garde-fous épistémiques fondamentaux

1. **Texte officiel faisant foi vs traduction / résumé / source secondaire / explication générée** : séparation stricte via `rendition_kind` et `text_authority` (y compris les 24 versions linguistiques également authentiques de l'UE). Les sources secondaires (`GLOBAL_LEXIFINA`, `CN_LAW_CORPUS`) ne sont jamais promues en droit officiel.
2. **Vérification sur 6 axes sans fusion** : `citation_resolved`, `quotation_matches_recorded_text`, `version_resolved_for_requested_date`, `source_authenticity_checked`, `proposition_supported` (`not_assessed`) et `applicability_to_facts` (`not_determined`) demeurent strictement distincts.
3. **Temps juridique (`as_of`) vs temps d'observation** : les dates d'adoption, de publication et d'entrée en vigueur sont séparées des dates de collecte ; les sources `current_only` refusent honnêtement toute projection historique.
4. **Visibilité totale des sources bloquées ou indisponibles** : `coverage` expose explicitement `sources_not_searched` et `filters_unsupported` sans jamais masquer un blocage `robots.txt` ou d'authentification derrière un résultat vide.
5. **Matrice transparente de 41 sources / 30 adaptateurs / 56 fixtures SHA-256** : consultable dans [data/registry/source_capability_matrix.json](data/registry/source_capability_matrix.json).

---

## Index léger, moteur LNM-R & Projet B (`counsel/`)

- **SQLite 3.51 FTS5 sans contenu à 3 pistes** : réduit la taille disque de **`-66,52 %`** sur 50 000 dispositions multilingues (`p95 = 2,75 ms` à chaud, rappel de **`100,0 %`** sur les termes rares), avec gouvernance de versions sur 4 axes, objets immuables adressés par SHA-256, téléchargements hors-ligne atomiques avec rollback et mode `--offline` à zéro requête réseau.
- **Moteur LNM-R** : cadrage de requêtes en 6 langues, relaxation progressive en 5 niveaux, stratification normative, pont de session sans `evidence_ref` et `legal://wiki/{slug}` invalidé automatiquement sur 7 déclencheurs de dérive.
- **Projet B ([`counsel/`](counsel/CHARTER.md))** : couche optionnelle Apache-2.0 strictement découplée (`src/` n'importe jamais `counsel/`), offrant 16 rôles de cabinet virtuel, 4 profils déontologiques distincts (`us_aba`, `cn_prc_lawyer_law`, `uk_sra`, `eu_ccbe_gdpr` incluant *Akzo Nobel*), les garde-fous logiciels G1–G6, un registre Red-Team chaîné par SHA-256 et **15 Agent Skills L1–L5**.

---

## Vérification et avertissement

```sh
npm run typecheck && npm run build
npm run test:all     # 18 suites de tests (191 réussis / 0 échec, R01–R21 & 30 requêtes aveugles à 100,0 % Recall@10)
npm run eval         # 141 requêtes de référence (100,0 %, MRR 1.0000) & 9/9 contrôles bloquants
npm run smoke:live   # Vérification réseau séparée sur les 30 adaptateurs (accès Internet requis)
```

> **Avertissement** : Alice Lex (`alex`) et `@global-legal/counsel` sont des outils déterministes de recherche et de vérification juridique. Ils ne fournissent **aucun conseil juridique**, ne créent aucune relation avocat-client et ne remplacent pas un avocat inscrit dans la juridiction compétente. Licence du code : [Apache-2.0](LICENSE).
