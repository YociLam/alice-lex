# Opposing-Counsel Attack Reference Guide

## 1. High-Yield Attack Matrix Across Legal Work Products

| Blue Team Artifact | Top Opposing-Counsel Kill Shots to Hunt First |
|---|---|
| **Litigation / Arbitration Claim** | Expired limitation / `除斥期间`; mandatory arbitration/forum bar; failure to give contractual notice/cure; missing element (`因果关系` / causation, reliance, damages mitigation); statutory safe harbor or proviso; negative facts contradicting contemporaneity. |
| **Commercial Contract Redline** | Asymmetric remedies creating hidden trap; invalid boilerplate under mandatory governing law (BGB § 307 / PRC Civil Code Arts. 497 & 506 / UCTA); uncapped indirect exposure via indemnity carve-outs; silent precedence conflict across SOW/DPA/MSA. |
| **Regulatory / Compliance Opinion** | Wrong `as_of` effective date (new amendment or transitional grace period ignored); extraterritorial trigger missed (e.g., GDPR Art. 3(2) / PIPL Art. 3(2)); in-house privilege lost under EU *Akzo Nobel*; unrepealed departmental rule (`coordination_review`). |

## 2. Rejecting Cosmetic Blue-Team "Fixes" (Anti-Hedging Audit)
When re-auditing Round 2 after Blue Team responds to a `needs_fix`:
- **INVALID Cosmetic Patch (Reject & Maintain `needs_fix`):** Blue Team leaves an unaddressed statutory proviso or unproven dispositive element intact and merely swaps `"Client will prevail"` → `"Client may likely have a reasonable argument to prevail"`.
- **VALID Substantive Cure (Upgrade to `survives`):** Blue Team fetches the proviso via Project A, establishes with record exhibits (`evidence_ref`) why the proviso's trigger condition does not apply (or candidly narrows the claim/relief and recalculates exposure in `L5/decision-memo`).

## 3. Hash-Chain Integrity Specification (`RedTeamFinding.row_hash`)
Each finding row hashes canonically serialized `{ prev_hash, finding_id, position_id, lens, severity, verdict, attack_summary, adverse_authority_refs, required_substantive_cure }` with SHA-256 (`prev_hash = "0000...0000"` for genesis entry), ensuring an immutable, tamper-evident audit trail for `L4/legal-opinion-qa` and supervising counsel.
