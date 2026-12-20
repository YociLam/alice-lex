# Evidence Sufficiency, Standards of Proof & Electronic Preservation Reference Guide

## 1. Cross-Jurisdiction Standards of Proof & Admissibility Traps

| Jurisdiction | Core Civil Standard of Proof | Heightened Standard Trigger | High-Frequency Electronic Evidence Trap |
|---|---|---|---|
| **Mainland China (`cn-mainland`)** | `high_probability_cn` (`高度可能性`, SPC Civil Evidence Rules / Civil Procedure Interpretation Art. 108) | Fraud, duress, malicious collusion, oral wills require proof "excluding reasonable doubt" (`排除合理怀疑`) | Isolated screenshots of WeChat/Alipay/email without original carrier (`原始载体`), timestamp/blockchain attestation, or notarization (`公证`) are frequently challenged on authenticity! |
| **United States (`us-*`)** | `preponderance` (> 50% more likely than not) | `clear_and_convincing` for fraud, punitive damages, patent invalidity | FRCP `37(e)` ESI spoliation sanctions if auto-delete policies (Slack/email/ephemeral messaging) are not suspended immediately upon reasonable anticipation of litigation; FRE 801–804 hearsay & FRE 901/902 authentication. |
| **United Kingdom (`uk-national`)** | Balance of probabilities (`preponderance`) | Cogent evidence proportionate to gravity of fraud/dishonesty allegations | Strict CPR Part 31 / PD 57AD disclosure duties requiring immediate document preservation notice to client and employees, including adverse documents! |
| **Germany / EU (`de-federal`, `eu-union`)** | Free judicial conviction (`freie richterliche Überzeugung`, ZPO § 286 — high subjective conviction approaching practical certainty) | Statutory presumptions & GDPR Art. 5(2) accountability shift burden onto data controller | Strict GDPR/employee-privacy limits on covertly reviewing employee private communications during internal investigations; consult local labor/privacy counsel before imaging BYOD devices! |

## 2. Circumstantial Inference Chain Calibration Example (Structural Pattern)
- **Raw Fact (`evidence_ref`):** Server access log shows departing engineer downloaded 14,200 CAD files to a personal USB drive at 02:14 AM two days before resigning.
- **Hidden Generalization:** Engineers who bulk-download proprietary design files to personal media late at night immediately before resigning generally intend unauthorized exfiltration.
- **`especially when` (Strengthens Inference):** The engineer had no project assignment touching those files, disabled endpoint logging, and accepted an offer at a direct competitor 4 days earlier.
- **`except when` (Weakens / Defeats Inference):** Company IT had instructed the engineer to back up an entire shared folder before a scheduled server migration, or the files were publicly released SDK documentation.
- **Actionable Takeaway:** Evidence & Investigation MUST check IT migration tickets, file classifications, and endpoint-log integrity BEFORE claiming the inference is airtight!
