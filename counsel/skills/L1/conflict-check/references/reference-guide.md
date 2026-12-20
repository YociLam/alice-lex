# Conflict-of-Interest Multi-Jurisdiction Reference Guide

## 1. Four-Jurisdiction Conflict Rule Comparison

| Jurisdiction Profile | Primary Authorities | Non-Waivable Bars (`blocked`) | Narrow Waivable Conditions (`waiver_required`) | Confidentiality Protection Rule |
|---|---|---|---|---|
| **`us_aba`** | ABA Model Rules `1.7`, `1.8`, `1.9`, `1.10` | Same-litigation/tribunal direct claim by one client against another (`1.7(b)(3)`); representation prohibited by law (`1.7(b)(2)`); lawyer cannot reasonably provide competent representation (`1.7(b)(1)`). | Informed consent **confirmed in writing** by each affected client (`1.7(b)(4)`, `1.9(a)`). Imputed firm conflicts checked under `1.10`. | Cannot reveal existing client's confidential info (`Rule 1.6`) when requesting waiver unless existing client consents. |
| **`cn_prc_lawyer_law`** | PRC Law on Lawyers Art. `39`; ACLA Conduct Rules Arts. `50–54` | Representing both opposing parties in the same case; matters where lawyer/close relatives have direct conflict of interest; representation violating statutory loyalty bars. | Non-litigation/former-matter indirect conflicts ONLY where permitted by PRC Conduct Rules with explicit written consent of all affected parties and zero misuse of secrets. | PRC Law on Lawyers Art. `38` strictly prohibits disclosing state secrets, trade secrets, or personal privacy of other clients. |
| **`uk_sra`** | SRA Code of Conduct Paras `6.1`, `6.2`, `6.3`, `6.5` | **Own-interest conflict (`Para 6.1`) — absolute, never waivable.** Client conflict outside the two narrow `6.2` exceptions. | Strictly limited to `substantially common interest` OR `competing for the same objective`, PLUS informed written consent, effective information safeguards (`Para 6.5`), and reasonableness. | Strict duty of confidentiality (`Para 6.3`) supersedes duty of disclosure (`Para 6.4`); if conflict impairs confidentiality, must decline/withdraw. |
| **`eu_ccbe_gdpr`** | CCBE Code of Conduct Art. `3.2`; National Bar Rules; GDPR | Acting for two or more clients in the same matter where conflict or significant risk of conflict exists (`3.2.1`); risk of breaching former client's confidence (`3.2.3`). | Subject to stricter national bar rules (e.g., German BRAO § 43a(4) *Parteiverrat* criminalizes representing conflicting interests in the same legal matter!). | CCBE Art. `2.3` timeless professional secrecy; GDPR data-minimization applies to conflict-check databases. |

## 2. Mid-Matter Conflict Re-Trigger Events
Re-run `L1/conflict-check` immediately (R5 halt brake) if ANY of the following occurs after initial clearance:
1. Counterparty assigns the contract or is acquired by another corporate group.
2. VDR diligence or litigation discovery reveals an undisclosed parent, guarantor, UBO, or co-defendant.
3. Counterparty brings a third-party claim / impleader joining an existing firm client.
4. A lateral attorney joins or an opposing counsel switches firms.

## 3. Entity Normalization Heuristics
- Strip punctuation, double spaces, and legal entity suffixes (`Inc`, `Corp`, `LLC`, `LLP`, `Ltd`, `PLC`, `GmbH`, `AG`, `S.A.`, `B.V.`, `株式会社`, `有限责任公司`, `股份有限公司`) before fuzzy matching, while keeping full legal names in the audit record.
- Check known trade names, brand names, ticker symbols, and bilingual transliterations separately.
- Treat exact substring or parent-group matches as at least `informational` requiring manual verification rather than silently ignoring them.
