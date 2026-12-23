# Accuracy evaluation

Measures how well a model assesses ASD STIG rules against a repository, before any scanning feature is built (plan Task 5A).

- `sample-app/` is a small Express application with deliberately planted compliant and non-compliant code. It is not meant to be run.
- `answers.yaml` is the answer key for 24 rules: 8 Open, 8 Not a finding, 4 Not applicable, and 4 that cannot be answered from a repository. The model never sees it.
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

## Findings

Not run yet.
