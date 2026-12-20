import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIRM_ROLE_IDS,
  PRACTICE_GROUP_IDS,
  PROJECT_A_MCP_TOOLS,
  RoleScopeRegistrySchema,
  type FirmRoleId,
  type RoleScopeManifest,
  type RoleScopeRegistry,
} from "../schemas/index.js";

// ---------------------------------------------------------------------------
// Static Least-Privilege Role Scope Linter
// (Inspired by Anthropic claude-for-legal scripts/lint-tool-scope.py)
// ---------------------------------------------------------------------------

export interface RoleScopeLintViolation {
  role_id: string;
  rule: string;
  message: string;
}

export interface RoleScopeLintResult {
  passed: boolean;
  checked_roles: number;
  violations: RoleScopeLintViolation[];
}

const VALID_MCP_TOOLS = new Set<string>(PROJECT_A_MCP_TOOLS);

const FORBIDDEN_BROAD_TOOL_PATTERNS: readonly RegExp[] = [
  /^(?:bash|shell|exec|terminal|sh|zsh|cmd)$/i,
  /^(?:write|edit|delete|fs_write|file_write)$/i,
  /^(?:slack|email|gmail|smtp|teams|webhook|http_post|curl|fetch|web_search|websearch)/i,
];

export function lintRoleScopeRegistry(
  rawRegistry: unknown,
): RoleScopeLintResult {
  const violations: RoleScopeLintViolation[] = [];

  const parsed = RoleScopeRegistrySchema.safeParse(rawRegistry);
  if (!parsed.success) {
    return {
      passed: false,
      checked_roles: 0,
      violations: [
        {
          role_id: "<registry>",
          rule: "SCHEMA_VALIDITY",
          message: `Role manifest registry failed schema validation: ${parsed.error.message}`,
        },
      ],
    };
  }

  const registry: RoleScopeRegistry = parsed.data;
  const byId = new Map<FirmRoleId, RoleScopeManifest>();

  for (const role of registry.roles) {
    if (byId.has(role.role_id)) {
      violations.push({
        role_id: role.role_id,
        rule: "NO_DUPLICATE_ROLE_ID",
        message: `Duplicate role_id "${role.role_id}" in manifests.json.`,
      });
    }
    byId.set(role.role_id, role);
  }

  // 1. All 16 required virtual law firm roles must be declared
  for (const requiredRoleId of FIRM_ROLE_IDS) {
    if (!byId.has(requiredRoleId)) {
      violations.push({
        role_id: requiredRoleId,
        rule: "REQUIRED_16_ROLES",
        message: `Missing required virtual law firm role "${requiredRoleId}".`,
      });
    }
  }

  // Verify every one of the 10 practice groups is mapped cleanly
  const practiceRoleGroups = new Set<string>();

  for (const role of registry.roles) {
    const p = role.permissions;

    // 2. Global invariants across ALL roles
    if (role.default_config_enabled) {
      violations.push({
        role_id: role.role_id,
        rule: "NO_DEFAULT_CONFIG_ENABLED",
        message:
          "default_config_enabled MUST be false (explicit opt-in tool allowlists only).",
      });
    }
    if (p.can_send_external) {
      violations.push({
        role_id: role.role_id,
        rule: "NO_AUTONOMOUS_EXTERNAL_SEND",
        message:
          "No virtual firm role may send external communications directly without G4 HITL approval.",
      });
    }
    if (!p.hitl_required_for_external_effects) {
      violations.push({
        role_id: role.role_id,
        rule: "HITL_REQUIRED_EXTERNAL_EFFECTS",
        message:
          "hitl_required_for_external_effects MUST be true for every role.",
      });
    }
    if (p.can_override_ethics_qa) {
      violations.push({
        role_id: role.role_id,
        rule: "NO_ETHICS_QA_OVERRIDE",
        message:
          "No role may override an independent Ethics & QA FAIL verdict.",
      });
    }
    if (p.can_bypass_conflict_check) {
      violations.push({
        role_id: role.role_id,
        rule: "NO_CONFLICT_BYPASS",
        message: "No role may bypass G1 Conflict Check.",
      });
    }

    // Tool allowlist validation (strictly known Project A MCP tools, zero broad/shell/messaging tools)
    for (const tool of role.allowed_mcp_tools) {
      if (FORBIDDEN_BROAD_TOOL_PATTERNS.some((re) => re.test(tool))) {
        violations.push({
          role_id: role.role_id,
          rule: "FORBIDDEN_BROAD_TOOL",
          message: `Forbidden broad/external tool "${tool}" declared in allowed_mcp_tools.`,
        });
      } else if (!VALID_MCP_TOOLS.has(tool)) {
        violations.push({
          role_id: role.role_id,
          rule: "UNKNOWN_MCP_TOOL",
          message: `Unknown tool "${tool}" not present in Project A's 10 deterministic MCP tools.`,
        });
      }
    }

    // Public egress MUST always enforce G2 query sanitization
    if (p.allow_public_network_egress && !p.requires_public_query_sanitization) {
      violations.push({
        role_id: role.role_id,
        rule: "PUBLIC_EGRESS_REQUIRES_G2_SANITIZATION",
        message:
          "Any role permitting public network egress MUST set requires_public_query_sanitization = true.",
      });
    }

    // 3. Orchestrator least-privilege (Managing Partner)
    if (role.role_id === "managing_partner") {
      if (role.allowed_mcp_tools.length > 0) {
        violations.push({
          role_id: role.role_id,
          rule: "ORCHESTRATOR_NO_MCP_TOOLSET",
          message:
            "Managing Partner orchestrator MUST NOT mount MCP tools directly; emit handoff_request to scoped roles instead.",
        });
      }
      if (p.can_write_blue_drafts || p.can_modify_client_files) {
        violations.push({
          role_id: role.role_id,
          rule: "ORCHESTRATOR_NO_DIRECT_WRITE",
          message:
            "Managing Partner MUST NOT directly write Blue-Team drafts or mutate client files.",
        });
      }
      if (p.allow_public_network_egress) {
        violations.push({
          role_id: role.role_id,
          rule: "ORCHESTRATOR_NO_PUBLIC_EGRESS",
          message: "Managing Partner MUST NOT perform direct public network egress.",
        });
      }
      if (!p.can_emit_handoff) {
        violations.push({
          role_id: role.role_id,
          rule: "ORCHESTRATOR_MUST_EMIT_HANDOFF",
          message: "Managing Partner MUST set can_emit_handoff = true.",
        });
      }
    }

    // 4. Matter Manager least-privilege
    if (role.role_id === "matter_manager") {
      if (p.allow_public_network_egress) {
        violations.push({
          role_id: role.role_id,
          rule: "MATTER_MANAGER_ZERO_PUBLIC_EGRESS",
          message:
            "Matter Manager MUST NOT execute public network egress with raw matter records.",
        });
      }
      if (role.allowed_workspace_scopes.includes("public")) {
        violations.push({
          role_id: role.role_id,
          rule: "MATTER_MANAGER_PRIVATE_SCOPE_ONLY",
          message:
            'Matter Manager MUST be scoped strictly to "private:matter-*" (no "public" scope).',
        });
      }
    }

    // 5. All 10 Practice Groups (Anti-Swarm-Bloat & Zero Direct Public Egress)
    if (role.category === "practice_group") {
      if (role.practice_group) {
        practiceRoleGroups.add(role.practice_group);
      } else {
        violations.push({
          role_id: role.role_id,
          rule: "PRACTICE_GROUP_ID_REQUIRED",
          message: "Practice group role MUST declare its practice_group slug.",
        });
      }
      if (role.always_spawn) {
        violations.push({
          role_id: role.role_id,
          rule: "ANTI_SWARM_BLOAT_DYNAMIC_ONLY",
          message:
            "Practice group MUST set always_spawn = false (never spawn all 10 groups blindly).",
        });
      }
      if (
        p.allow_public_network_egress ||
        role.allowed_workspace_scopes.includes("public")
      ) {
        violations.push({
          role_id: role.role_id,
          rule: "PRACTICE_GROUP_PRIVATE_SCOPE_ONLY",
          message:
            "Practice groups MUST operate inside private:matter-* and route public queries through legal_research.",
        });
      }
    }

    // 6. Legal Research
    if (role.role_id === "legal_research") {
      if (p.can_write_blue_drafts || p.can_modify_client_files) {
        violations.push({
          role_id: role.role_id,
          rule: "LEGAL_RESEARCH_NO_DELIVERABLE_WRITE",
          message:
            "Legal Research MUST NOT directly author client deliverables or mutate client files.",
        });
      }
      if (!p.can_write_citation_ledger) {
        violations.push({
          role_id: role.role_id,
          rule: "LEGAL_RESEARCH_CITATION_LEDGER_REQUIRED",
          message:
            "Legal Research MUST maintain the offset-only CitationLedger (can_write_citation_ledger = true).",
        });
      }
    }

    // 7. Evidence & Investigation — Strictly Zero-Egress private:matter-* ONLY
    if (role.role_id === "evidence_investigation") {
      if (p.allow_public_network_egress) {
        violations.push({
          role_id: role.role_id,
          rule: "EVIDENCE_STRICT_ZERO_EGRESS",
          message:
            "Evidence & Investigation MUST be strictly zero-egress (allow_public_network_egress = false).",
        });
      }
      if (
        role.allowed_workspace_scopes.length !== 1 ||
        role.allowed_workspace_scopes[0] !== "private:matter-*"
      ) {
        violations.push({
          role_id: role.role_id,
          rule: "EVIDENCE_PRIVATE_MATTER_ONLY",
          message:
            'Evidence & Investigation allowed_workspace_scopes MUST be strictly ["private:matter-*"].',
        });
      }
    }

    // 8. Red Team — Strictly Read-Only on Blue-Team Drafts
    if (role.role_id === "red_team") {
      if (!p.can_read_blue_drafts) {
        violations.push({
          role_id: role.role_id,
          rule: "RED_TEAM_MUST_READ_DRAFTS",
          message: "Red Team MUST be able to read Blue-Team drafts.",
        });
      }
      if (p.can_write_blue_drafts || p.can_modify_client_files) {
        violations.push({
          role_id: role.role_id,
          rule: "RED_TEAM_READ_ONLY_ON_BLUE_DRAFTS",
          message:
            "Red Team MUST be strictly read-only on Blue-Team drafts and client files (can_write_blue_drafts = false, can_modify_client_files = false).",
        });
      }
      if (!p.can_append_red_team_ledger) {
        violations.push({
          role_id: role.role_id,
          rule: "RED_TEAM_LEDGER_APPEND_REQUIRED",
          message:
            "Red Team MUST have append-only access to the hash-chained Red-Team ledger.",
        });
      }
    }

    // 9. Ethics & QA — Independent Unoverridable Veto
    if (role.role_id === "ethics_qa") {
      if (!p.holds_unoverridable_fail_veto) {
        violations.push({
          role_id: role.role_id,
          rule: "ETHICS_QA_UNOVERRIDABLE_VETO",
          message:
            "Ethics & QA MUST hold holds_unoverridable_fail_veto = true.",
        });
      }
      if (p.can_write_blue_drafts || p.can_modify_client_files) {
        violations.push({
          role_id: role.role_id,
          rule: "ETHICS_QA_INDEPENDENCE",
          message:
            "Independent Ethics & QA reviewer MUST NOT author or mutate Blue-Team drafts.",
        });
      }
      if (!role.allowed_mcp_tools.includes("legal_verify_citations")) {
        violations.push({
          role_id: role.role_id,
          rule: "ETHICS_QA_REQUIRES_CITATION_VERIFIER",
          message:
            'Ethics & QA MUST include "legal_verify_citations" in allowed_mcp_tools.',
        });
      }
    }
  }

  for (const group of PRACTICE_GROUP_IDS) {
    if (!practiceRoleGroups.has(group)) {
      violations.push({
        role_id: `practice_${group}`,
        rule: "ALL_10_PRACTICE_GROUPS_DECLARED",
        message: `Missing practice group manifest for "${group}".`,
      });
    }
  }

  return {
    passed: violations.length === 0,
    checked_roles: registry.roles.length,
    violations,
  };
}

export function lintRoleScopeFile(manifestPath?: string): RoleScopeLintResult {
  const target =
    manifestPath ??
    fileURLToPath(new URL("../roles/manifests.json", import.meta.url));
  const raw = JSON.parse(fs.readFileSync(target, "utf8")) as unknown;
  return lintRoleScopeRegistry(raw);
}

function isExecutedDirectly(metaUrl: string): boolean {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(metaUrl))
    );
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

if (isExecutedDirectly(import.meta.url)) {
  const argIdx = process.argv.indexOf("--file");
  const customFile =
    argIdx !== -1 && process.argv[argIdx + 1]
      ? path.resolve(process.argv[argIdx + 1]!)
      : undefined;
  const result = lintRoleScopeFile(customFile);
  if (result.passed) {
    console.log(
      `PASS: lint-role-scope verified ${result.checked_roles}/16 virtual law firm roles with 0 least-privilege violations.`,
    );
    process.exit(0);
  } else {
    console.error(
      `FAIL: lint-role-scope detected ${result.violations.length} least-privilege violation(s):`,
    );
    for (const v of result.violations) {
      console.error(`  - [${v.role_id}] (${v.rule}): ${v.message}`);
    }
    process.exit(1);
  }
}
