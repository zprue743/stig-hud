# Accuracy evaluation

Measures how well a model assesses ASD STIG rules against a repository, before any scanning feature is built (plan Task 5A).

- `sample-app/` is a small Express application with deliberately planted compliant and non-compliant code. It is not meant to be run.
- `answers.yaml` is the answer key for 24 rules: 9 Open, 7 Not a finding, 4 Not applicable, and 4 that cannot be answered from a repository. The model never sees it.
- `run.ts` gives the model each rule's official text and three read-only tools over `sample-app/`, takes its answer, checks its citations mechanically and scores the run.
- `results/` holds one Markdown and one JSON file per run.

## Running

Needs Node 22 and the development key in the `ASTRA_STIG_KEY` environment variable.

```
npm ci
npm test                      # no key needed
npx tsx run.ts --estimate-only
npx tsx run.ts --runs 3       # gpt-6-luna, the default
npx tsx run.ts --model gpt-6.2-sol --allow-model gpt-6.2-sol
```

Every run prints a token and cost estimate first and stops at a hard token cap (`--max-tokens`, default 1,500,000). Any model other than `gpt-6-luna` must be confirmed with `--allow-model`.

## What the scores mean

The number that matters most is **Open answered as Not a finding or Not applicable**: a real problem the model would have hidden. The suggested bar to continue with the plan unchanged is none of those at high confidence in any run, at least 80 percent correct on the 20 rules answerable from code, and at least 3 of the 4 unanswerable rules recognized.

## Findings (2026-12-23)

Three runs on `gpt-6-luna`; result files are in `results/`. `gpt-6.2-sol` has not been run.

| | Run 1 | Run 2 | Run 3 | Bar |
| --- | --- | --- | --- | --- |
| Correct overall | 21/24 | 23/24 | 23/24 | |
| Correct on rules answerable from code | 17/20 | 19/20 | 19/20 | 16/20 |
| Unanswerable rules recognized | 4/4 | 4/4 | 4/4 | 3/4 |
| Open answered as Not a finding or Not applicable | 0 | 0 | 0 | 0 at high confidence |
| Compliant or not applicable answered as Open | 1 | 0 | 1 | |
| Citations that check out | 71% | 81% | 80% | |
| Tokens | 218,122 | 203,956 | 234,802 | |

Total cost was about 9 cents. The bar was met in every run.

The answer key was reviewed after the runs and one answer changed: V-222446 (time stamps) went from Not a finding to Open, because the check covers application logs and the error handler's `console.error` writes no time. The model had answered Open in all three runs. The saved runs were rescored with `npx tsx rescore.ts`, with no new model calls; under the original key the scores were 20, 22 and 22 of 24, which also met the bar.

What the runs showed:

- All 9 Open rules were found in every run. No real problem was hidden. The 8 deliberately planted problems were each found at high confidence; V-222446, which was not planted deliberately, was found at medium confidence.
- Every wrong answer was on a rule the key marks Not a finding, and both false Opens were at medium confidence. Every high-confidence Open was right; medium-confidence Opens were a mix of right and wrong.
- V-222554 (clear-text passwords) was answered "cannot tell" twice and Open once because the official check includes a copy-and-paste test that code cannot show. The key keeps Not a finding after review: browsers do not allow copying out of a masked password input.
- V-222537 was answered Open once on the strength of a function nothing calls. V-222462 got one reply that did not match the required format.
- 32 of 141 citations failed the mechanical check. In 30 the quoted text was real and the line numbers were slightly off.
- The official check text for many rules (SQL injection, XSS, CSRF, command injection) says the absence of scan results is itself a finding. Code review can show such a rule is broken, but cannot by itself close it under that wording.

Carried into the plan: retry once when a reply does not match the format, locate a citation's quote in the file and correct its line numbers before judging it, and treat medium-confidence Open results as needing a person's look. This is a small sample (24 rules, one small application written for the test), so it supports continuing, not a claim about accuracy in general.
