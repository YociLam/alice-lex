# Contract Review & Mandatory Statutory Audit Reference Guide

## 1. High-Priority Mandatory Statutory Overrides to Check via Project A
*(Always fetch exact verbatim text for the contract's governing law & `as_of` date — never assert invalidity from memory.)*

| Governing Law | Statutory Trap Area | Concrete Issue to Verify in Project A |
|---|---|---|
| **Mainland China (`cn-mainland`)** | Standard-form clauses (`格式条款`) & non-excludable liability | PRC Civil Code Arts. `496–497` (duty to highlight material standard terms; invalidation of clauses unreasonably exempting drafter's liability, increasing counterparty's burden, or excluding principal rights) and Art. `506` (void exemption for personal injury or intentional/gross-negligence property damage). |
| **Germany (`de-federal`)** | Standard Business Terms (`AGB-Kontrolle`) | BGB `§§ 305–310` (especially `§ 307` unreasonable disadvantage — even in **B2B** contracts, German courts routinely strike boilerplate US-style broad liability caps and blanket consequential-damages waivers!). |
| **United Kingdom (`uk-national`)** | Unfair Contract Terms & Penalty Doctrine | Unfair Contract Terms Act 1977 (UCTA `s.2(1)` absolute bar on excluding negligence liability for death/personal injury; `s.3` reasonableness test for standard written terms) & English penalty-clause doctrine (*Cavendish Square Holding v Makdessi*). |
| **United States (`us-*`)** | State Non-Compete Bans, Auto-Renewal & Unconscionability | California Bus. & Prof. Code `§ 16600` voiding non-competes (even disguised inside NDAs!), state automatic-renewal statutes, UCC `§ 2-302` unconscionability & `§ 2-719` failure of essential purpose. |
| **EU / Cross-Border Data (`eu-union`, `cn-mainland`)** | Mandatory Processor Clauses & Transfers | GDPR Art. `28(3)` mandatory contractual checklist, invalidation of US-only transfer assumptions post-*Schrems II*, CN PIPL Art. `21` & Arts. `38–40` cross-border transfer prerequisites. |

## 2. Deontic Drafting Discipline for Redlines
- **`shall`**: Binding legal duty / covenant ("Vendor shall notify Customer within 24 hours...").
- **`shall not`**: Binding legal prohibition ("Vendor shall not use Customer Data to train foundation models...").
- **`may`**: Permissive discretion ("Customer may terminate for convenience upon 30 days' written notice...").
- **`if ... then` / `unless` / `provided that`**: Explicit condition precedent or exception — place conditions right next to the duty they modify to eliminate structural ambiguity.
- Avoid ambiguous `will` (future prediction vs. duty) and vague commercial fillers ("reasonable best efforts" without defining objective criteria).
