# Client Intake Reference Guide

## 1. Facts-Before-Law Question Transformation Patterns

| Anti-Pattern (Leading / Coaching — FORBIDDEN) | Compliant Non-Leading Funnel Probe |
|---|---|
| "Did you sign under duress because they threatened to fire you?" | "Describe the exact conversation and circumstances around when you signed the document." |
| "Remember, under the statute you only win if you objected within 15 days — did you object by then?" | "After you received the notice on [date], what communications, if any, took place over the next month, and on what exact dates?" |
| "So the landlord had no contractual right to raise rent?" | "Do you have a copy of the written lease and any addenda or chat messages discussing rent changes? What do they say?" |
| "You definitely preserved all Slack logs, right?" | "Which messaging apps, email systems, or devices were used, and do any of them auto-delete messages?" |

## 2. Three Catastrophes Escalation Triggers

| Catastrophe | Immediate Red-Flag Signals | Required Fail-Closed Action |
|---|---|---|
| **1. Conflict of Interest** | Adverse entity matches current/former client, affiliate, parent/subsidiary, or opposing counsel matter | Halt substantive intake before receiving deep secrets; run `L1/conflict-check`; enforce G1 block. |
| **2. Imminent Limitation / Filing Clock** | Court summons, arbitration notice, agency subpoena, termination notice, DSAR receipt, or event > 1–3 years old | Trigger `IMMINENT_DEADLINE_ALERT`; route immediately to `L1/deadline-management` + supervising counsel SLA (`<= 2h`). |
| **3. Emergency Protective Action** | Auto-deleting chat/email, departing employee wiping laptop, imminent eviction/asset transfer, arrest/dawn raid, witness tampering risk | Issue immediate Evidence Preservation / Legal Hold warning; warn against self-help or evidence alteration; escalate to licensed counsel immediately. |

## 3. Cross-Tradition Intake & Witness-Contact Caveats
- **Common Law (`us-*`, `uk-*`):** Broad discovery & spoliation sanctions make immediate electronic Legal Hold critical; attorney-client privilege requires confidentiality (third-party presence may waive privilege).
- **Civil Law (`de-federal`, `fr-national`, `cn-mainland`):** Out-of-court witness interviewing or rehearsing witness testimony is restricted or viewed with severe judicial suspicion in several civil-law systems (notably Germany, where professional rules prohibit influencing witnesses prior to court examination). Always flag this constraint before any party contacts non-party witnesses.
- **EU Competition Proceedings (*Akzo Nobel* C-550/07):** Warn corporate in-house teams that internal legal-department intake memos may **not** enjoy EU Legal Professional Privilege in European Commission competition investigations.
