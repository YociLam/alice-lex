# Fail-Closed Checklist — Matter Management (`L1`)

Every `BLOCK` gate must pass on matter provisioning, state transitions, and briefing synthesis.

- [ ] **[BLOCK] Conflict Gate Cleared (G1):** `conflict_check.status === "cleared"` OR `waiver_required` with verified human `reviewer_attestation.waiver_ref` before transitioning out of `intake_pending`.
- [ ] **[BLOCK] Strict 1:1 Private Scope Bound (G2):** `workspace_scope` equals `private:matter-<matter_id>`; zero cross-matter data imported and zero private documents routed through `"public"` scope.
- [ ] **[BLOCK] Privacy Tier Floor Enforced (G3):** `privacy_tier_floor` matches `PracticeProfile` and is `<= 2` (or `1`) for `privileged: true` matters; Tier 4–5 blocked.
- [ ] **[BLOCK] Selective Team Assembly Verified (Anti-Bloat):** Complexity Tier (`0`, `1`, `2`, or `3`) is explicitly justified and `selected_practice_groups.length` strictly respects tier caps (`<= 1` for Tier 0–1, `<= 3` for Tier 2, `<= 4` for Tier 3 — NEVER blindly spawning all 10 groups).
- [ ] **[BLOCK] R4/R5/R6 Brakes Configured:** Explicit numeric `budget_caps` (`max_steps`, `max_red_team_rounds`, `max_tool_calls`), R5 conflict/staleness halt hook, and R6 state-locked tool permissions are recorded.
- [ ] **[BLOCK] MissingFactsRegister Active:** Every unverified dispositive or material fact is logged with owner and impact instead of being assumed silently.
- [ ] **[BLOCK] Evidence Pack Reproducibility Hash Logged:** `legal_build_evidence_pack` (or CLI fallback) executed in `private:matter-<id>` and `evidence_pack_hash` + `coverage_gaps` recorded.
- [ ] **[BLOCK] HITL Lock Verified for External Actions (G4):** Any external client delivery, counterparty transmission, or filing is locked in `awaiting_hitl_approval` with `scope_hash` verification.
