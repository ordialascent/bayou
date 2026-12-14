---
kcal_budget: 2200
protein_target_g: 150
---
# Budget rules

The values above are the only place these numbers are defined. The Days table reads them.

- **Budget:** `kcal_budget` kcal per day. `remaining` is the budget minus what was eaten that day.
- **Protein target:** `protein_target_g` grams per day.
- **Debt:** the running sum of (kcal eaten − budget) over every logged day up to and including that day. Above zero, Chris owes calories. Below zero, he has credit.
- A day with no logged meals does not count towards debt.
