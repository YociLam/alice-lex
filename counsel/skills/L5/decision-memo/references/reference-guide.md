# Executive Decisioning, Quantitative Counseling & BATNA Reference Guide

## 1. Present-Value & Expected-Value Computation Formulas
- **Single-Branch Present Value:** `PV = FV / (1 + i)^n`
  - `FV`: Gross recovery or liability in year `n`, net of collectability haircut (`collectability_factor ∈ [0, 1]`) and tax adjustment.
  - `i`: Client annual discount rate / weighted average cost of capital (state explicitly, e.g., `8%`–`12%`).
  - `n`: Realistic years to actual cash receipt or payment (trial + appeal + enforcement, NOT merely filing date!).
- **Net Expected Value of Litigation / Action Option:**
  `Net EV = Σ [ p_k × PV(Outcome_k) ] − PV(Client Legal & Expert Fees) − Σ [ p_loss × PV(Adverse Fee-Shifting Exposure) ]`
- **Hard Complexity Ceiling:** Keep decision trees to **`<= 4` primary uncertainty forks** (e.g., Fork 1: Motion to Dismiss / Jurisdiction -> Fork 2: Liability -> Fork 3: Damages Band -> Fork 4: Appeal / Collectability). Overly bushy 10-fork trees create false mathematical precision while obscuring the 2–3 variables that actually decide the case.

## 2. Calibrating Probability Bands (Replacing Vague Verbal Labels)

| Vague Phrase (FORBIDDEN Alone!) | Required Quantitative Replacement Discipline |
|---|---|
| "Good chance" / "Likely" | State explicit numeric probability range (e.g., `55%–70%`, base `62%`) + cite the 2–3 specific evidentiary/legal drivers behind the band + show sensitivity if a `MissingFactsRegister` item breaks unfavorably. |
| "Low risk" / "Remote" | State explicit tail probability (e.g., `5%–15%`) AND pair with worst-case magnitude (a `10%` probability of a `$50M` bet-the-company judgment or criminal sanction is NOT ignorable!). |
| "Should settle" | Present exact Net EV of Litigation BATNA vs. concrete Settlement ZOPA range + non-monetary impacts so the **client** decides whether to accept, counter, or litigate. |

## 3. Jurisdiction Fee-Shifting & Privilege Reminders for Executive Memos
- **Fee-Shifting:** English / German / many international arbitration tribunals follow cost-follows-the-event ("loser pays"), sharply widening the variance between winning and losing branches; US courts generally follow the American Rule absent statutory or contractual fee-shifting.
- **Cross-Border Privilege Warning:** Remind executive leadership in EU/cross-border matters that board-circulated strategy memos authored solely by in-house counsel may lack Legal Professional Privilege in European Commission competition proceedings (*Akzo Nobel* C-550/07) — structure external-counsel channels accordingly.
