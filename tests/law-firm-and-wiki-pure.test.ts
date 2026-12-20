import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import {
  ALL_PLAYBOOK_RESOURCE_URIS,
  LAW_FIRM_PROMPT_NAMES,
  PLAYBOOK_INDEX_URI,
  PRACTICE_PLAYBOOKS,
  PracticePlaybookIndexSchema,
  PracticePlaybookSchema,
  registerLawFirmWorkflows,
} from "../src/mcp/law-firm-workflows.js";
import {
  applyWikiInvalidationDecisions,
  evaluateWikiInvalidation,
  WikiInvalidationDecisionSchema,
  type CorpusChangeEvent,
  type WikiClaimAnchor,
  type WikiPageMetadata,
} from "../src/ops/wiki-dependencies.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEmptyChangeEvent(
  overrides: Partial<CorpusChangeEvent> = {},
): CorpusChangeEvent {
  return {
    changed_fragment_ids: [],
    removed_fragment_ids: [],
    changed_work_ids: [],
    before_after_pins: [],
    status_changes: [],
    gate_changes: [],
    new_relation_edges: [],
    prospective_commencements: [],
    new_enactments: [],
    current_civil_date: "2026-06-15",
    new_epoch: 10,
    is_rollback: false,
    ...overrides,
  };
}

function getPromptText(
  result: Awaited<ReturnType<Client["getPrompt"]>>,
): string {
  assert.ok(result.messages.length >= 1, "Prompt must return at least one message");
  const first = result.messages[0];
  assert.ok(first, "First prompt message must exist");
  assert.equal(first.content.type, "text");
  return first.content.text;
}

// ---------------------------------------------------------------------------
// Part 1: Law Firm MCP Workflows & Structured Playbook Resources
// ---------------------------------------------------------------------------

describe("Law Firm MCP Workflows (Prompts + Static Playbook Resources)", () => {
  it("registers 5 partner-grade prompts and 6 static JSON playbook resources with zero extra resource templates", async () => {
    const server = new McpServer({
      name: "law-firm-workflows-test-server",
      version: "1.0.0",
    });
    registerLawFirmWorkflows(server);

    const client = new Client({
      name: "law-firm-workflows-test-client",
      version: "1.0.0",
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Verify listPrompts()
      const listedPrompts = await client.listPrompts();
      const promptNames = listedPrompts.prompts.map((p) => p.name).sort();
      assert.deepEqual(promptNames, [...LAW_FIRM_PROMPT_NAMES].sort());

      // Verify required/optional argument declarations are surfaced
      const opinionMeta = listedPrompts.prompts.find(
        (p) => p.name === "law_firm_legal_opinion",
      );
      assert.ok(opinionMeta);
      const opinionArgNames = (opinionMeta.arguments ?? []).map((a) => a.name);
      assert.ok(opinionArgNames.includes("legal_issue"));
      assert.ok(opinionArgNames.includes("fact_summary"));
      assert.ok(opinionArgNames.includes("jurisdictions"));
      assert.ok(opinionArgNames.includes("as_of"));
      assert.ok(opinionArgNames.includes("client_role"));
      assert.ok(opinionArgNames.includes("risk_tolerance"));
      assert.ok(opinionArgNames.includes("workspace_scope"));

      // 2. Verify listResources() and listResourceTemplates()
      const listedResources = await client.listResources();
      const resourceUris = listedResources.resources.map((r) => r.uri).sort();
      assert.deepEqual(resourceUris, [...ALL_PLAYBOOK_RESOURCE_URIS].sort());

      const listedTemplates = await client.listResourceTemplates();
      assert.equal(
        listedTemplates.resourceTemplates.length,
        0,
        "Static playbook resources must not add ResourceTemplates",
      );

      // 3. Verify readResource() on legal://playbooks/index
      const indexRead = await client.readResource({ uri: PLAYBOOK_INDEX_URI });
      assert.equal(indexRead.contents.length, 1);
      const indexContent = indexRead.contents[0];
      assert.ok(indexContent && "text" in indexContent);
      assert.equal(indexContent.mimeType, "application/json");
      const parsedIndex = PracticePlaybookIndexSchema.parse(
        JSON.parse(indexContent.text),
      );
      assert.equal(
        parsedIndex.text_authority,
        "practice_playbook_non_authoritative",
      );
      assert.equal(parsedIndex.jurisdiction_neutral, true);
      assert.equal(parsedIndex.zero_server_side_llm_calls, true);
      assert.equal(parsedIndex.playbooks.length, 5);
      assert.equal(
        parsedIndex.epistemic_guardrails.require_6_axis_verification,
        true,
      );
      assert.equal(
        parsedIndex.epistemic_guardrails.forbid_unverified_citations,
        true,
      );

      // 4. Verify readResource() on all 5 individual playbooks
      assert.equal(PRACTICE_PLAYBOOKS.length, 5);
      for (const expectedPlaybook of PRACTICE_PLAYBOOKS) {
        const readRes = await client.readResource({
          uri: expectedPlaybook.resource_uri,
        });
        assert.equal(readRes.contents.length, 1);
        const content = readRes.contents[0];
        assert.ok(content && "text" in content);
        assert.equal(content.mimeType, "application/json");

        const parsed = PracticePlaybookSchema.parse(JSON.parse(content.text));
        assert.equal(parsed.playbook_id, expectedPlaybook.playbook_id);
        assert.equal(
          parsed.text_authority,
          "practice_playbook_non_authoritative",
        );
        assert.equal(
          parsed.epistemic_guardrails.require_6_axis_verification,
          true,
        );
        assert.equal(
          parsed.epistemic_guardrails.forbid_unverified_citations,
          true,
        );
        assert.equal(
          parsed.epistemic_guardrails
            .require_confidentiality_abstraction_before_public_search,
          true,
        );
        assert.ok(
          parsed.epistemic_guardrails.non_attorney_client_disclaimer
            .toLowerCase()
            .includes("attorney-client"),
        );
        assert.ok(
          parsed.epistemic_guardrails.high_stakes_counsel_escalation_triggers
            .length >= 3,
        );
        for (const cue of parsed.limitation_period_cues) {
          assert.equal(cue.must_verify_against_primary_statute, true);
        }
      }

      // 5. Verify getPrompt() on all 5 prompts
      const opinionRes = await client.getPrompt({
        name: "law_firm_legal_opinion",
        arguments: {
          legal_issue: "Cross-border non-compete enforceability upon termination",
          fact_summary: "Senior engineer exited after 3 years; 18-month clause.",
          jurisdictions: "national-a, subnational-b",
          as_of: "2026-06-15",
          client_role: "employer",
          risk_tolerance: "conservative",
          workspace_scope: "private:matter-42",
        },
      });
      const opinionText = getPromptText(opinionRes);
      assert.match(opinionText, /CREAC/);
      assert.match(opinionText, /Fact-Intake Gap Analysis/);
      assert.match(opinionText, /legal_capabilities/);
      assert.match(opinionText, /legal_search\(expand_context=true\)/);
      assert.match(opinionText, /legal_fetch/);
      assert.match(opinionText, /legal_history/);
      assert.match(opinionText, /legal_related/);
      assert.match(opinionText, /Red Team/i);
      assert.match(opinionText, /legal_verify_citations/);
      assert.match(opinionText, /6-axis/i);
      assert.match(opinionText, /legal_build_evidence_pack/);
      assert.match(opinionText, /High \/ Medium \/ Low/);
      assert.match(opinionText, /Conservative \/ Balanced \/ Aggressive/);
      assert.match(opinionText, /High-Stakes Action Triggers/i);
      assert.match(opinionText, /private:matter-42/);

      const aidRes = await client.getPrompt({
        name: "legal_aid_action_plan",
        arguments: {
          situation_summary: "Received 7-day notice to vacate after reporting repair defects.",
          jurisdiction: "municipality-x",
          event_date: "2026-06-10",
          urgency_level: "urgent",
          user_language: "English",
        },
      });
      const aidText = getPromptText(aidRes);
      assert.match(aidText, /Plain-Language Rights Summary/i);
      assert.match(aidText, /Do Immediately \/ Do NOT Do/);
      assert.match(aidText, /Evidence Preservation Checklist/);
      assert.match(aidText, /Verified Deadlines/);
      assert.match(aidText, /Unverified Deadlines/);
      assert.match(aidText, /4-Stage Escalation Ladder/);
      assert.match(aidText, /Written Negotiation/);
      assert.match(aidText, /Regulatory/);
      assert.match(aidText, /Mediation/);
      assert.match(aidText, /Legal-Aid/i);
      assert.match(aidText, /Emergency High-Stakes Counsel Escalation/i);
      assert.match(aidText, /legal_verify_citations/);

      const contractRes = await client.getPrompt({
        name: "contract_clause_review",
        arguments: {
          clause_text:
            "Acme Corp shall have zero liability for any claim whatsoever, including gross negligence, and Customer indemnifies Acme indefinitely.",
          contract_type: "Enterprise SaaS MSA",
          jurisdiction: "jurisdiction-y",
          party_position: "customer",
          as_of: "2026-06-15",
          workspace_scope: "private:deal-9",
        },
      });
      const contractText = getPromptText(contractRes);
      assert.match(contractText, /CONFIDENTIALITY ABSTRACTION RULE/i);
      assert.match(
        contractText,
        /NEVER pass raw confidential `clause_text`.*public `legal_search`/i,
      );
      assert.match(contractText, /Mandatory statutory prohibitions/i);
      assert.match(contractText, /default/i);
      assert.match(contractText, /unfair-terms/i);
      assert.match(
        contractText,
        /Original Clause \| Statutory\/Commercial Risk \| Preferred Redline \| Fallback Position \| Walk-Away Boundary \| Verified Citation/,
      );
      assert.match(contractText, /legal_verify_citations/);
      assert.match(contractText, /6 axes/i);

      const disputeRes = await client.getPrompt({
        name: "dispute_evidence_strategy",
        arguments: {
          dispute_summary: "Supplier failed to deliver custom components after prepayment.",
          claim_or_defense: "Breach of commercial supply contract and restitution",
          jurisdiction: "jurisdiction-z",
          procedural_forum: "commercial arbitration",
          as_of: "2026-06-15",
          workspace_scope: "private:arb-7",
        },
      });
      const disputeText = getPromptText(disputeRes);
      assert.match(disputeText, /Elements-of-Claim \/ Defense Proof Matrix/);
      assert.match(disputeText, /Burden & Standard of Proof/);
      assert.match(disputeText, /Documentary\/Electronic Evidence/);
      assert.match(disputeText, /Anticipated Counter-Arguments/);
      assert.match(disputeText, /Legal Hold/);
      assert.match(disputeText, /legal_build_evidence_pack/);
      assert.match(disputeText, /legal_verify_citations/);

      const regulatoryRes = await client.getPrompt({
        name: "regulatory_risk_assessment",
        arguments: {
          business_activity: "Cross-border automated credit scoring API for retail lenders",
          jurisdictions: "supranational-a, national-b, subnational-c",
          as_of: "2026-06-15",
          sector: "financial services and AI governance",
          workspace_scope: "public",
        },
      });
      const regulatoryText = getPromptText(regulatoryRes);
      assert.match(regulatoryText, /`in_force`/);
      assert.match(regulatoryText, /`not_yet_in_force`/);
      assert.match(regulatoryText, /`functional_non_equivalence`/);
      assert.match(regulatoryText, /Enforcement Exposure Tiers/);
      assert.match(regulatoryText, /Coverage/i);
      assert.match(regulatoryText, /legal_verify_citations/);
      assert.match(regulatoryText, /legal_build_evidence_pack/);

      // 6. Verify minimal required-only arguments succeed on all 5 prompts
      const minOpinion = await client.getPrompt({
        name: "law_firm_legal_opinion",
        arguments: {
          legal_issue: "Statutory warranty duration",
          fact_summary: "Goods delivered defective after 30 days.",
        },
      });
      assert.ok(getPromptText(minOpinion).includes("Statutory warranty duration"));

      const minAid = await client.getPrompt({
        name: "legal_aid_action_plan",
        arguments: {
          situation_summary: "Employer withheld final paycheck.",
        },
      });
      assert.ok(getPromptText(minAid).includes("Employer withheld final paycheck."));

      const minContract = await client.getPrompt({
        name: "contract_clause_review",
        arguments: {
          clause_text: "Seller disclaims all implied warranties.",
          contract_type: "Supply Agreement",
          jurisdiction: "jur-a",
          party_position: "buyer",
        },
      });
      assert.ok(getPromptText(minContract).includes("CONFIDENTIALITY ABSTRACTION RULE"));

      const minDispute = await client.getPrompt({
        name: "dispute_evidence_strategy",
        arguments: {
          dispute_summary: "Delayed milestone delivery under service contract.",
          claim_or_defense: "Contractual damages",
          jurisdiction: "jur-a",
        },
      });
      assert.ok(getPromptText(minDispute).includes("Legal Hold"));

      const minReg = await client.getPrompt({
        name: "regulatory_risk_assessment",
        arguments: {
          business_activity: "Cross-border e-commerce marketplace",
          jurisdictions: "jur-a, jur-b",
        },
      });
      assert.ok(getPromptText(minReg).includes("functional_non_equivalence"));
    } finally {
      await client.close();
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Part 2: Pure Deterministic Wiki Dependency & Multi-Trigger Invalidation
// ---------------------------------------------------------------------------

describe("Pure Deterministic Wiki Dependency & Multi-Trigger Invalidation Engine", () => {
  const basePage: WikiPageMetadata = {
    workspace_scope: "public",
    slug: "employment-termination",
    status: "verified",
    verified_epoch: 10,
    valid_as_of_date: "2026-05-01",
    watched_jurisdictions: ["jur-a"],
    watched_topics: ["employment", "severance"],
    text_authority: "generated_explanation",
  };

  const baseClaim: WikiClaimAnchor = {
    workspace_scope: "public",
    page_slug: "employment-termination",
    claim_id: "claim-1",
    claim_type: "primary_rule",
    work_id: "work-labor-code",
    version_id: "ver-2025",
    fragment_id: "frag-art-40",
    anchored_snapshot_hash: "a".repeat(64),
    anchored_content_sha256: "b".repeat(64),
    anchored_version_status: "in_force",
    source_id: "src-official-gazette",
  };

  it("Trigger 1: invalidates on snapshot_hash_changed and content_sha256_changed without false positives on identical hashes", () => {
    // 1a. Snapshot hash changed via before_after_pins
    const snapChanged = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        changed_fragment_ids: ["frag-art-40"],
        changed_work_ids: ["work-labor-code"],
        before_after_pins: [
          {
            fragment_id: "frag-art-40",
            work_id: "work-labor-code",
            version_id: "ver-2025",
            before_snapshot_hash: "a".repeat(64),
            after_snapshot_hash: "c".repeat(64),
            before_content_sha256: "b".repeat(64),
            after_content_sha256: "b".repeat(64),
          },
        ],
      }),
    );
    assert.equal(snapChanged.length, 1);
    const d1 = WikiInvalidationDecisionSchema.parse(snapChanged[0]);
    assert.equal(d1.should_invalidate, true);
    assert.equal(d1.next_status, "stale_needs_reverification");
    assert.deepEqual(
      d1.reasons.map((r) => r.code),
      ["snapshot_hash_changed"],
    );
    assert.deepEqual(d1.affected_claim_ids, ["claim-1"]);

    // 1b. Content SHA-256 changed while snapshot_hash remained identical
    const contentChanged = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        before_after_pins: [
          {
            fragment_id: "frag-art-40",
            before_snapshot_hash: "a".repeat(64),
            after_snapshot_hash: "a".repeat(64),
            before_content_sha256: "b".repeat(64),
            after_content_sha256: "d".repeat(64),
          },
        ],
      }),
    );
    assert.equal(contentChanged[0]?.should_invalidate, true);
    assert.deepEqual(
      contentChanged[0]?.reasons.map((r) => r.code),
      ["content_sha256_changed"],
    );

    // 1c. Identical hashes (case-insensitive) do NOT invalidate
    const unchanged = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        changed_fragment_ids: ["frag-art-40"],
        before_after_pins: [
          {
            fragment_id: "frag-art-40",
            before_snapshot_hash: "A".repeat(64),
            after_snapshot_hash: "A".repeat(64),
            before_content_sha256: "B".repeat(64),
            after_content_sha256: "B".repeat(64),
          },
        ],
      }),
    );
    assert.equal(unchanged[0]?.should_invalidate, false);
    assert.equal(unchanged[0]?.next_status, "verified");
    assert.deepEqual(unchanged[0]?.reasons, []);
  });

  it("Trigger 2: invalidates on fragment_or_work_removed (both fragment removal and whole-work removal)", () => {
    const fragRemoved = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        removed_fragment_ids: ["frag-art-40"],
      }),
    );
    assert.equal(fragRemoved[0]?.should_invalidate, true);
    assert.deepEqual(
      fragRemoved[0]?.reasons.map((r) => r.code),
      ["fragment_or_work_removed"],
    );
    assert.deepEqual(fragRemoved[0]?.affected_claim_ids, ["claim-1"]);

    const workRemoved = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        removed_work_ids: ["work-labor-code"],
      }),
    );
    assert.equal(workRemoved[0]?.should_invalidate, true);
    assert.deepEqual(
      workRemoved[0]?.reasons.map((r) => r.code),
      ["fragment_or_work_removed"],
    );
  });

  it("Trigger 3: invalidates on version_status_changed EVEN WHEN verbatim text bytes are 100% identical", () => {
    const decisions = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        changed_work_ids: ["work-labor-code"],
        before_after_pins: [
          {
            fragment_id: "frag-art-40",
            work_id: "work-labor-code",
            version_id: "ver-2025",
            before_snapshot_hash: "a".repeat(64),
            after_snapshot_hash: "a".repeat(64),
            before_content_sha256: "b".repeat(64),
            after_content_sha256: "b".repeat(64),
          },
        ],
        status_changes: [
          {
            work_id: "work-labor-code",
            version_id: "ver-2025",
            before_status: "in_force",
            after_status: "repealed",
            effective_date: "2026-06-01",
            reason: "Repealed by omnibus labor reform act",
          },
        ],
      }),
    );

    assert.equal(decisions[0]?.should_invalidate, true);
    assert.equal(decisions[0]?.next_status, "stale_needs_reverification");
    assert.deepEqual(
      decisions[0]?.reasons.map((r) => r.code),
      ["version_status_changed"],
      "Must emit only version_status_changed when text bytes and hashes are identical",
    );
    assert.deepEqual(decisions[0]?.affected_claim_ids, ["claim-1"]);
  });

  it("Trigger 4: invalidates on source_gate_changed when source is downgraded to blocked/restricted, and ignores no-op gate entries", () => {
    const downgraded = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        gate_changes: [
          {
            source_id: "src-official-gazette",
            before_gate: "permitted_open",
            after_gate: "restricted_by_robots_txt",
            reason: "Publisher added Disallow directive",
          },
        ],
      }),
    );
    assert.equal(downgraded[0]?.should_invalidate, true);
    assert.deepEqual(
      downgraded[0]?.reasons.map((r) => r.code),
      ["source_gate_changed"],
    );
    assert.match(downgraded[0]?.reasons[0]?.detail ?? "", /restricted\/blocked/);

    const noopGate = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        gate_changes: [
          {
            source_id: "src-official-gazette",
            before_gate: "permitted_open",
            after_gate: "permitted_open",
          },
        ],
      }),
    );
    assert.equal(noopGate[0]?.should_invalidate, false);
  });

  it("Trigger 5: invalidates on new_related_authority_added for amends/repeals/supersedes/interprets/implements even when cited bytes are unchanged, while ignoring passive cites edges", () => {
    const invalidatingTypes = [
      "amends",
      "repeals",
      "supersedes",
      "interprets",
      "implements",
    ] as const;

    for (const relType of invalidatingTypes) {
      const decisions = evaluateWikiInvalidation(
        [basePage],
        [baseClaim],
        makeEmptyChangeEvent({
          before_after_pins: [
            {
              fragment_id: "frag-art-40",
              before_snapshot_hash: "a".repeat(64),
              after_snapshot_hash: "a".repeat(64),
              before_content_sha256: "b".repeat(64),
              after_content_sha256: "b".repeat(64),
            },
          ],
          new_relation_edges: [
            {
              source_work_id: `work-new-${relType}`,
              target_work_id: "work-labor-code",
              relation_type: relType,
              effective_date: "2026-06-01",
            },
          ],
        }),
      );
      assert.equal(
        decisions[0]?.should_invalidate,
        true,
        `Edge type ${relType} must trigger invalidation`,
      );
      assert.deepEqual(
        decisions[0]?.reasons.map((r) => r.code),
        ["new_related_authority_added"],
      );
      assert.equal(decisions[0]?.reasons[0]?.relation_type, relType);
      assert.equal(
        decisions[0]?.reasons[0]?.related_work_id,
        `work-new-${relType}`,
      );
    }

    // Inverse edge on cited work (amended_by) also triggers
    const inverseRes = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        new_relation_edges: [
          {
            source_work_id: "work-labor-code",
            target_work_id: "work-omnibus-2026",
            relation_type: "amended_by",
          },
        ],
      }),
    );
    assert.equal(inverseRes[0]?.should_invalidate, true);
    assert.deepEqual(
      inverseRes[0]?.reasons.map((r) => r.code),
      ["new_related_authority_added"],
    );

    // Passive edges (cites, cited_by, related_document) do NOT trigger
    const passiveRes = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        new_relation_edges: [
          {
            source_work_id: "work-commentary-1",
            target_work_id: "work-labor-code",
            relation_type: "cites",
          },
          {
            source_work_id: "work-other-2",
            target_work_id: "work-labor-code",
            relation_type: "related_document",
          },
        ],
      }),
    );
    assert.equal(passiveRes[0]?.should_invalidate, false);
  });

  it("Trigger 6: invalidates on prospective_commencement_reached on/after effective_from for cited and watched not_yet_in_force versions, and NOT before effective_from", () => {
    const prospectiveClaim: WikiClaimAnchor = {
      ...baseClaim,
      claim_id: "claim-prospective",
      version_id: "ver-2026-future",
      anchored_version_status: "not_yet_in_force",
    };

    // One day before commencement -> must NOT invalidate
    const beforeDate = evaluateWikiInvalidation(
      [basePage],
      [prospectiveClaim],
      makeEmptyChangeEvent({
        current_civil_date: "2026-06-30",
        prospective_commencements: [
          {
            work_id: "work-labor-code",
            version_id: "ver-2026-future",
            effective_from: "2026-07-01",
          },
        ],
      }),
    );
    assert.equal(beforeDate[0]?.should_invalidate, false);

    // Exact commencement date -> MUST invalidate cited page
    const onDate = evaluateWikiInvalidation(
      [basePage],
      [prospectiveClaim],
      makeEmptyChangeEvent({
        current_civil_date: "2026-07-01",
        prospective_commencements: [
          {
            work_id: "work-labor-code",
            version_id: "ver-2026-future",
            effective_from: "2026-07-01",
          },
        ],
      }),
    );
    assert.equal(onDate[0]?.should_invalidate, true);
    assert.deepEqual(
      onDate[0]?.reasons.map((r) => r.code),
      ["prospective_commencement_reached"],
    );
    assert.deepEqual(onDate[0]?.affected_claim_ids, ["claim-prospective"]);

    // Watched-domain prospective commencement (uncited work matching watched jurisdiction & topic)
    const watchedPageOnly = evaluateWikiInvalidation(
      [basePage],
      [],
      makeEmptyChangeEvent({
        current_civil_date: "2026-08-02",
        prospective_commencements: [
          {
            work_id: "work-new-severance-reg",
            version_id: "ver-1",
            effective_from: "2026-08-01",
            jurisdiction_id: "JUR-A",
            topic_tags: ["Severance"],
          },
        ],
      }),
    );
    assert.equal(watchedPageOnly[0]?.should_invalidate, true);
    assert.deepEqual(
      watchedPageOnly[0]?.reasons.map((r) => r.code),
      ["prospective_commencement_reached"],
    );
    assert.equal(watchedPageOnly[0]?.reasons[0]?.matched_jurisdiction, "jur-a");
  });

  it("Trigger 7a & 7b: invalidates on watched_domain_new_enactment and epoch_rollback_requires_recheck", () => {
    // 7a. Watched jurisdiction + topic match triggers; scholarship & mismatched domains ignored
    const enactmentRes = evaluateWikiInvalidation(
      [basePage],
      [],
      makeEmptyChangeEvent({
        new_enactments: [
          {
            work_id: "work-new-statute",
            jurisdiction_id: "jur-a",
            topic_tags: ["employment", "wages"],
            authority_level: "primary_legislation",
          },
          {
            work_id: "work-other-jur",
            jurisdiction_id: "jur-z",
            topic_tags: ["employment"],
            authority_level: "primary_legislation",
          },
          {
            work_id: "work-other-topic",
            jurisdiction_id: "jur-a",
            topic_tags: ["maritime"],
            authority_level: "primary_legislation",
          },
          {
            work_id: "work-law-review",
            jurisdiction_id: "jur-a",
            topic_tags: ["employment"],
            authority_level: "scholarly_secondary",
          },
        ],
      }),
    );
    assert.equal(enactmentRes[0]?.should_invalidate, true);
    assert.equal(enactmentRes[0]?.reasons.length, 1);
    assert.equal(
      enactmentRes[0]?.reasons[0]?.code,
      "watched_domain_new_enactment",
    );
    assert.equal(enactmentRes[0]?.reasons[0]?.work_id, "work-new-statute");
    assert.deepEqual(enactmentRes[0]?.reasons[0]?.matched_topics, [
      "employment",
    ]);

    // 7b. Epoch rollback (rewind model: verified_epoch 10 > new_epoch 8)
    const rewindRollback = evaluateWikiInvalidation(
      [basePage],
      [baseClaim],
      makeEmptyChangeEvent({
        new_epoch: 8,
        is_rollback: true,
      }),
    );
    assert.equal(rewindRollback[0]?.should_invalidate, true);
    assert.deepEqual(
      rewindRollback[0]?.reasons.map((r) => r.code),
      ["epoch_rollback_requires_recheck"],
    );

    // 7b. Epoch rollback with explicit rollback_to_epoch floor preserves earlier pages
    const olderPage: WikiPageMetadata = {
      ...basePage,
      slug: "older-stable-page",
      verified_epoch: 5,
    };
    const targetedRollback = evaluateWikiInvalidation(
      [basePage, olderPage],
      [],
      makeEmptyChangeEvent({
        new_epoch: 11,
        is_rollback: true,
        rollback_to_epoch: 7,
      }),
    );
    const decisionBySlug = new Map(targetedRollback.map((d) => [d.slug, d]));
    assert.equal(
      decisionBySlug.get("employment-termination")?.should_invalidate,
      true,
    );
    assert.equal(
      decisionBySlug.get("older-stable-page")?.should_invalidate,
      false,
    );
  });

  it("enforces strict composite (workspace_scope, slug) isolation, preserves unaffected pages, sorts deterministically, and is 100% idempotent", () => {
    const pages: WikiPageMetadata[] = [
      {
        workspace_scope: "private:matter-2",
        slug: "shared-topic",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: ["jur-b"],
        watched_topics: ["tax"],
      },
      {
        workspace_scope: "public",
        slug: "shared-topic",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: ["jur-a"],
        watched_topics: ["privacy"],
      },
      {
        workspace_scope: "private:matter-1",
        slug: "shared-topic",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: ["jur-c"],
        watched_topics: ["contracts"],
      },
      {
        workspace_scope: "public",
        slug: "unaffected-same-work-other-fragment",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: ["jur-z"],
        watched_topics: ["unrelated"],
      },
    ];

    const claims: WikiClaimAnchor[] = [
      {
        workspace_scope: "public",
        page_slug: "shared-topic",
        claim_id: "c-pub",
        claim_type: "primary_rule",
        work_id: "work-1",
        version_id: "v1",
        fragment_id: "frag-1",
        anchored_snapshot_hash: "1".repeat(64),
        anchored_version_status: "in_force",
      },
      {
        workspace_scope: "public",
        page_slug: "unaffected-same-work-other-fragment",
        claim_id: "c-pub-other",
        claim_type: "primary_rule",
        work_id: "work-1",
        version_id: "v1",
        fragment_id: "frag-2",
        anchored_snapshot_hash: "2".repeat(64),
        anchored_version_status: "in_force",
      },
      {
        workspace_scope: "private:matter-1",
        page_slug: "shared-topic",
        claim_id: "c-m1",
        claim_type: "primary_rule",
        work_id: "work-m1",
        version_id: "v1",
        fragment_id: "frag-m1",
        anchored_snapshot_hash: "3".repeat(64),
        anchored_version_status: "in_force",
      },
      {
        workspace_scope: "private:matter-2",
        page_slug: "shared-topic",
        claim_id: "c-m2",
        claim_type: "primary_rule",
        work_id: "work-m2",
        version_id: "v1",
        fragment_id: "frag-m2",
        anchored_snapshot_hash: "4".repeat(64),
        anchored_version_status: "in_force",
      },
    ];

    // Change only frag-m1 (cited in private:matter-1) and frag-1 (cited in public/shared-topic)
    const event = makeEmptyChangeEvent({
      changed_fragment_ids: ["frag-1", "frag-m1"],
      changed_work_ids: ["work-1", "work-m1"],
      before_after_pins: [
        {
          fragment_id: "frag-1",
          work_id: "work-1",
          before_snapshot_hash: "1".repeat(64),
          after_snapshot_hash: "9".repeat(64),
        },
        {
          fragment_id: "frag-m1",
          work_id: "work-m1",
          before_snapshot_hash: "3".repeat(64),
          after_snapshot_hash: "8".repeat(64),
        },
      ],
    });

    const pagesSnapshotBefore = structuredClone(pages);
    const claimsSnapshotBefore = structuredClone(claims);

    const run1 = evaluateWikiInvalidation(pages, claims, event);
    const run2 = evaluateWikiInvalidation(
      [...pages].reverse(),
      [...claims].reverse(),
      event,
    );

    // Deterministic sorting and zero input mutation
    assert.deepEqual(run1, run2);
    assert.deepEqual(pages, pagesSnapshotBefore);
    assert.deepEqual(claims, claimsSnapshotBefore);

    assert.deepEqual(
      run1.map((d) => [d.workspace_scope, d.slug]),
      [
        ["private:matter-1", "shared-topic"],
        ["private:matter-2", "shared-topic"],
        ["public", "shared-topic"],
        ["public", "unaffected-same-work-other-fragment"],
      ],
    );

    const byKey = new Map(
      run1.map((d) => [`${d.workspace_scope}::${d.slug}`, d]),
    );
    assert.equal(
      byKey.get("private:matter-1::shared-topic")?.should_invalidate,
      true,
    );
    assert.deepEqual(
      byKey.get("private:matter-1::shared-topic")?.affected_claim_ids,
      ["c-m1"],
    );
    assert.equal(
      byKey.get("private:matter-2::shared-topic")?.should_invalidate,
      false,
      "Same slug in private:matter-2 must remain completely isolated and untouched",
    );
    assert.equal(byKey.get("public::shared-topic")?.should_invalidate, true);
    assert.deepEqual(byKey.get("public::shared-topic")?.affected_claim_ids, [
      "c-pub",
    ]);
    assert.equal(
      byKey.get("public::unaffected-same-work-other-fragment")
        ?.should_invalidate,
      false,
      "Unaffected fragment in the same work must remain untouched when granular fragment pins exist",
    );

    // Workspace-scoped private rollback never affects public or other private workspaces
    const privateRollback = evaluateWikiInvalidation(
      pages,
      claims,
      makeEmptyChangeEvent({
        workspace_scope: "private:matter-1",
        new_epoch: 5,
        is_rollback: true,
      }),
    );
    const privateByKey = new Map(
      privateRollback.map((d) => [`${d.workspace_scope}::${d.slug}`, d]),
    );
    assert.equal(
      privateByKey.get("private:matter-1::shared-topic")?.should_invalidate,
      true,
    );
    assert.equal(
      privateByKey.get("private:matter-2::shared-topic")?.should_invalidate,
      false,
    );
    assert.equal(
      privateByKey.get("public::shared-topic")?.should_invalidate,
      false,
    );

    // Idempotency after applying decisions
    const updatedOnce = applyWikiInvalidationDecisions(pages, run1);
    const runAfterApply = evaluateWikiInvalidation(updatedOnce, claims, event);
    const updatedTwice = applyWikiInvalidationDecisions(
      updatedOnce,
      runAfterApply,
    );
    assert.deepEqual(updatedTwice, updatedOnce);
    assert.deepEqual(
      runAfterApply.map((d) => ({
        scope: d.workspace_scope,
        slug: d.slug,
        should_invalidate: d.should_invalidate,
        next_status: d.next_status,
        reasons: d.reasons,
        affected_claim_ids: d.affected_claim_ids,
      })),
      run1.map((d) => ({
        scope: d.workspace_scope,
        slug: d.slug,
        should_invalidate: d.should_invalidate,
        next_status: d.next_status,
        reasons: d.reasons,
        affected_claim_ids: d.affected_claim_ids,
      })),
    );

    // Rejects duplicate composite (workspace_scope, slug)
    assert.throws(
      () =>
        evaluateWikiInvalidation(
          [pages[1]!, { ...pages[1]! }],
          claims,
          makeEmptyChangeEvent(),
        ),
      /Duplicate wiki page composite key/,
    );

    // Rejects malformed civil dates
    assert.throws(
      () =>
        evaluateWikiInvalidation(
          pages,
          claims,
          makeEmptyChangeEvent({ current_civil_date: "2026-02-30" }),
        ),
      /current_civil_date must be YYYY-MM-DD/,
    );
  });

  it("handles mixed granular fragment diffs alongside coarse work-level changes and omitted anchored_content_sha256", () => {
    const pages: WikiPageMetadata[] = [
      {
        workspace_scope: "public",
        slug: "page-coarse-work",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: [],
        watched_topics: [],
      },
      {
        workspace_scope: "public",
        slug: "page-content-only-delta",
        status: "verified",
        verified_epoch: 10,
        watched_jurisdictions: [],
        watched_topics: [],
      },
    ];
    const claims: WikiClaimAnchor[] = [
      {
        workspace_scope: "public",
        page_slug: "page-coarse-work",
        claim_id: "c-coarse",
        claim_type: "primary_rule",
        work_id: "work-coarse",
        version_id: "v1",
        fragment_id: "frag-coarse",
        anchored_snapshot_hash: "a".repeat(64),
        anchored_version_status: "in_force",
      },
      {
        workspace_scope: "public",
        page_slug: "page-content-only-delta",
        claim_id: "c-content",
        claim_type: "primary_rule",
        work_id: "work-granular",
        version_id: "v1",
        fragment_id: "frag-granular",
        anchored_snapshot_hash: "b".repeat(64),
        anchored_version_status: "in_force",
      },
    ];

    const decisions = evaluateWikiInvalidation(
      pages,
      claims,
      makeEmptyChangeEvent({
        changed_work_ids: ["work-coarse", "work-granular"],
        before_after_pins: [
          {
            fragment_id: "frag-granular",
            work_id: "work-granular",
            before_snapshot_hash: "b".repeat(64),
            after_snapshot_hash: "b".repeat(64),
            before_content_sha256: "1".repeat(64),
            after_content_sha256: "2".repeat(64),
          },
        ],
      }),
    );

    const bySlug = new Map(decisions.map((d) => [d.slug, d]));
    assert.equal(bySlug.get("page-coarse-work")?.should_invalidate, true);
    assert.deepEqual(
      bySlug.get("page-coarse-work")?.reasons.map((r) => r.code),
      ["snapshot_hash_changed"],
    );
    assert.equal(bySlug.get("page-content-only-delta")?.should_invalidate, true);
    assert.deepEqual(
      bySlug.get("page-content-only-delta")?.reasons.map((r) => r.code),
      ["content_sha256_changed"],
    );
  });
});
