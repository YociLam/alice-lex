# Matter Workspace & Executive Briefing (`MatterRecord`)

> **Work-Product Notice:** `DRAFT_AI_ASSISTED_WORK_PRODUCT_NOT_LICENSED_LEGAL_ADVICE`
> Matter coordination workspace and internal synthesis for supervising counsel. External distribution requires Ethics & QA PASS and Human-in-the-Loop `scope_hash` sign-off.

## 1. Canonical Matter State (`MatterRecord`)

```json
{
  "matter_id": "m-<YYYY>-<seq>",
  "workspace_scope": "private:matter-m-<YYYY>-<seq>",
  "title": "<Matter Title>",
  "complexity_tier": 1,
  "state": "<intake_pending | active_research | active_drafting | red_team_review | ethics_qa_gate | awaiting_hitl_approval | approved_for_delivery | closed_archived>",
  "jurisdictions": ["<jurisdiction_id>"],
  "selected_practice_groups": ["<1 to 4 selected groups ONLY>"],
  "privacy_tier_floor": 2,
  "privileged": true,
  "conflict_check_ref": "chk-<YYYYMMDD>-<seq>",
  "evidence_pack_hash": "<64-char SHA-256 or pending>",
  "red_team_rounds": 0,
  "budget_caps": {
    "max_steps": 25,
    "max_red_team_rounds": 2,
    "max_tool_calls": 30
  },
  "approval_gate": {
    "required": true,
    "target_action": "<external_client_delivery | counterparty_redline | court_or_regulator_filing | contract_execution>",
    "scope_hash": null
  }
}
```

## 2. Dynamic Team Assembly Rationale (Anti-Swarm-Bloat)
- **Assigned Complexity Tier:** `Tier <0|1|2|3>` — `<concise justification>`
- **Selected Practice Groups (`<N>` of 10):** `<group_slug>: <specific mandate>`
- **Deliberately Excluded Groups:** `<brief confirmation why remaining departments are not spawned>`

## 3. Master MissingFactsRegister

| ID | Missing Fact / Unreviewed Artifact | Impact (`dispositive` / `material` / `background`) | Assigned Owner | Target Date | Status |
|---|---|---|---|---|---|
| `MF-01` | `<description>` | `<impact>` | `<role/person>` | `<YYYY-MM-DD>` | `open` |

## 4. Open Deadlines & Document Version Ledger
- **Critical Deadlines (Linked to `L1/deadline-management`):** `<summary table or link>`
- **Document Versions:**

| Version | Artifact | SHA-256 (`scope_hash`) | Owner Role | Red Team Status | Ethics & QA Status | HITL Status |
|---|---|---|---|---|---|---|
| `v0.1` | `<filename>` | `<sha256>` | `<role>` | `<pending/quiescent>` | `<pending/PASS/FAIL>` | `<locked/approved>` |

## 5. Cross-Team Synthesis & Audience Briefing (`<GC / Managing Partner / Client>`)
- **Executive Status (Bottom Line Up Front):** `<3-5 concise sentences>`
- **Substantive Findings Across Active Groups:** `<synthesized points + inter-group tensions resolved/flagged>`
- **Unresolved Red Team Risks & Trade-Offs:** `<carry forward all surviving/open risks transparently>`
- **Immediate Next Decisions Required From Human Counsel:** `<action items>`

## 6. Formal Disclosure Header (G6)
- **Applicable Jurisdictions & Traditions:** `<list>`
- **Research `as_of` Date:** `<YYYY-MM-DD>`
- **Project A Evidence Pack Hash & Coverage Gaps:** `<reproducibility_hash + coverage_gaps>`
- **Ethics Profiles Enforced:** `<list>`
- **HITL Approval Status:** `<pending_attorney_approval | not_required_internal_research>`
