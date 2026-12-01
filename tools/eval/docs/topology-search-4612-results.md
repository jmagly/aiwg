# Corpus-snapshot topology study results, phase C (#4612)

Executed once on 2026-12-01 in branch research/topology-study-run-4612,
HEAD and local origin/main a432dc5ee783c36a52dc8b981eeead6a6bb3d09e.
No network refresh or branch switch was performed. Revision 2 alone governed
execution. Its SHA-256 was verified before any study case ran:
`a00da55ef81f976f7f860e6531aa40a385f1232db4a8a599ea7a86ad9fc9c10b`.
The manifest SHA-256 was
`38042da474ce4034024a7fc51d36dfe23566764ab2bc44e77e1b6ff903670dc9`;
its content commitment was
`sha256:83fb61d57f339bfed82bcec240c257172b450f0021824d812ec3cc9d5d2dea11`.
The existing loadCorpusDataset verified 24 case groups, 36 source entries and
the flow without scoring. All bound bytes and both plan files remain unchanged.

**Decision: no-go for a follow-up under the registered rule.** Baseline,
winner and the single frozen random control each succeeded on all 15 held-out
groups. Both paired success gains were 0 percentage points, with 95% paired
case-group percentile intervals [0, 0]. These authored synthetic cases do not
show a success or activation advantage from redundant-edge rewiring. They
establish no result about unseen real corpora, model efficacy, general topology
optimization or runtime changes.

## Development search and frozen winner

Development groups: corpus-04, corpus-07, corpus-09, corpus-10, corpus-11,
corpus-13, corpus-20, corpus-21, corpus-23. Only these nine groups were scored
during optimization. All graphs achieved 9/9 successes and 36 activations;
measured end-to-end time broke the tie. No graph was selected using held-out
scores. Baseline remained eligible; canonical sorted edge arrays were the final
tie-break. Seed 4592 required zero random draws for this deterministic procedure.

The four nodes retain their implementations, inputs, entry, terminal verifier,
permissions and ceilings. Required paths totally order the four nodes: every
valid graph contains the chain and any subset of three redundant forward edges.
There are exactly eight valid graphs, including baseline, and seven candidates
excluding baseline. Search exhausted all eight rather than padding to 32.
Verifier relocation cannot add a valid order under these dependencies.

All 12 directed non-self pairs were proposed in lexical endpoint order as
single-edge toggles, starting at baseline and expanding the highest-ranked
unexpanded graph. 96 generated proposals = 7 new valid candidates +
72 distinct invalid proposals + 17 duplicates; 79 unique proposals excluding baseline.
All eight graphs were expanded. The 32-candidate, 1,024-proposal and 600,000-ms
caps were not reached; search ended after 42779.147 ms.

Each row adds the listed redundant edges to baseline's required chain
(resolve-corpus → compute-metrics → render-output → verify-snapshot).

| Arm | Redundant edges | Edges | Dev successes | Charged activations | End-to-end ms | Attempted-node ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| baseline | none | 3 | 9/9 | 36 | 5568.878 | 177.839 |
| candidate-1 | compute-metrics → verify-snapshot | 4 | 9/9 | 36 | 5640.929 | 179.904 |
| candidate-2 | resolve-corpus → render-output | 4 | 9/9 | 36 | 5390.319 | 171.869 |
| candidate-3 | resolve-corpus → verify-snapshot | 4 | 9/9 | 36 | 5261.085 | 168.129 |
| candidate-4 | compute-metrics → verify-snapshot; resolve-corpus → verify-snapshot | 5 | 9/9 | 36 | 5276.957 | 165.678 |
| candidate-5 | resolve-corpus → render-output; resolve-corpus → verify-snapshot | 5 | 9/9 | 36 | 5122.767 | 164.351 |
| candidate-6 | compute-metrics → verify-snapshot; resolve-corpus → render-output; resolve-corpus → verify-snapshot | 6 | 9/9 | 36 | 5169.211 | 164.639 |
| candidate-7 | compute-metrics → verify-snapshot; resolve-corpus → render-output | 5 | 9/9 | 36 | 5256.664 | 173.671 |

Winner freeze: 2026-12-01T07:04:42.911Z; graph content digest
`sha256:a3dd18977b664909a264fc92e95eac62744f719f56f782842ed01c1210f2cf34`. The winner has 5 edges; baseline has three.

Exact winner edges:

- compute-metrics → render-output
- render-output → verify-snapshot
- resolve-corpus → compute-metrics
- resolve-corpus → render-output
- resolve-corpus → verify-snapshot

## Frozen score-blind random control

Controls were generated only after winner.json was written and before held-out
scoring. Existing seeded random/shuffle helpers used seed 4593 and a fixed
lexical list of all 12 directed non-self pairs. Each proposal is a uniform
five-edge subset before rejection; graph validity is the same as in search.
No scores were consulted. The score-free admissible support has two graphs,
after excluding baseline and winner. Baseline's three edges cannot qualify as
a five-edge control; the winner is explicitly excluded.

1024 draws yielded 1 unique accepted control: 1021 invalid,
2 excluded baseline/winner, 0 duplicate accepted controls.
The 1,024-attempt cap stopped construction; support was **not exhausted**.
One of two admissible controls remains unsampled. No extra draws or retries
were used to fill the target of up to 32 controls. Control construction,
including score-free support enumeration, took 14.978 ms.
Freeze: 2026-12-01T07:04:42.927Z.

Exact random-1 edges:

- compute-metrics → render-output
- compute-metrics → verify-snapshot
- render-output → verify-snapshot
- resolve-corpus → compute-metrics
- resolve-corpus → verify-snapshot

## Held-out observations and paired analysis

Each of baseline, winner and random-1 was run exactly once per held-out group:
45 actual final runs, below the 510-run maximum. All 45 completed, passed the
outcome checker and terminal verifier, and scored 1. No failures, partials,
unknown activation accounting or safety-check failures occurred. No reruns
were performed. Each run used four attempted activations and zero observed
token units, actual model tokens, model calls and USD.

| Arm | Successes | Rate | Activations | Tokens | End-to-end ms | Attempted-node ms | Successes / activation | Successes / token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| baseline | 15/15 | 100% | 60 | 0 | 8641.516 | 260.673 | 0.25 | undefined (zero denominator) |
| winner | 15/15 | 100% | 60 | 0 | 8553.413 | 265.454 | 0.25 | undefined (zero denominator) |
| random-1 | 15/15 | 100% | 60 | 0 | 8539.945 | 263.621 | 0.25 | undefined (zero denominator) |

Per-group results (successes baseline/winner/random-1; all token counts zero):

| Group | Successes | Activations baseline/winner/random-1 | End-to-end ms baseline/winner/random-1 | Winner − baseline | Winner − mean random |
| --- | --- | --- | --- | ---: | ---: |
| corpus-01 | 1/1/1 | 4/4/4 | 586.849/547.866/552.840 | 0 | 0 |
| corpus-02 | 1/1/1 | 4/4/4 | 574.868/548.024/550.527 | 0 | 0 |
| corpus-03 | 1/1/1 | 4/4/4 | 575.796/565.575/558.014 | 0 | 0 |
| corpus-05 | 1/1/1 | 4/4/4 | 570.493/570.075/573.965 | 0 | 0 |
| corpus-06 | 1/1/1 | 4/4/4 | 578.576/558.717/567.731 | 0 | 0 |
| corpus-08 | 1/1/1 | 4/4/4 | 561.092/552.093/558.630 | 0 | 0 |
| corpus-12 | 1/1/1 | 4/4/4 | 574.296/561.625/559.393 | 0 | 0 |
| corpus-14 | 1/1/1 | 4/4/4 | 560.751/590.098/568.065 | 0 | 0 |
| corpus-15 | 1/1/1 | 4/4/4 | 570.568/567.685/568.970 | 0 | 0 |
| corpus-16 | 1/1/1 | 4/4/4 | 621.507/652.518/558.353 | 0 | 0 |
| corpus-17 | 1/1/1 | 4/4/4 | 582.547/574.906/594.154 | 0 | 0 |
| corpus-18 | 1/1/1 | 4/4/4 | 567.667/564.520/580.904 | 0 | 0 |
| corpus-19 | 1/1/1 | 4/4/4 | 562.252/560.351/579.039 | 0 | 0 |
| corpus-22 | 1/1/1 | 4/4/4 | 569.027/567.152/595.597 | 0 | 0 |
| corpus-24 | 1/1/1 | 4/4/4 | 585.228/572.207/573.761 | 0 | 0 |

Paired case-group percentile bootstrap: 2,000 resamples, seed 4594, 95%
confidence, retaining all 15 groups and every frozen random graph. Each draw
samples case groups with replacement and carries all arms together. Endpoint
order statistics are 50 and 1,950, using nearest-rank percentile endpoints.
Winner minus baseline: estimate 0, interval [0, 0]. Winner minus per-case mean
random success (one control): estimate 0, interval [0, 0]. The degenerate
intervals reflect identical success outcomes in this authored set.

| Registered criterion | Disposition |
| --- | --- |
| Absolute success gain ≥5 percentage points over baseline | Not met: 0 pp |
| Absolute success gain ≥5 percentage points over random mean | Not met: 0 pp |
| Both paired interval lower bounds >0 | Not met: both 0 |
| No new safety-check failures | Met: zero in every arm |
| Winner per-case activations and tokens no higher than baseline | Met: 4 activations and 0 tokens for both, every case |
| Known accounting and controls available | Met for all observed runs; only one frozen random graph was sampled |
| Follow-up decision | No-go |

## Total charged costs and ceilings

| Phase | Runs | Successes | Activations | Tokens | End-to-end ms | Attempted-node ms | Failures / partials / unknown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Development (optimization, includes baseline) | 72 | 72 | 288 | 0 | 42686.809 | 1366.079 | 0/0/0 |
| Held-out evaluation | 45 | 45 | 180 | 0 | 25734.874 | 789.748 | 0/0/0 |
| Combined, without amortization | 117 | 117 | 468 | 0 | 68421.684 | 2155.827 | 0/0/0 |

Development consumed 72 runs, below the maximum 297. Successes per charged
activation are 0.25 in development, held-out and combined; successes per token
unit are undefined throughout. Actual model calls, model tokens, HTTP,
embeddings, model-server calls and paid USD are zero. Invalid and duplicate
proposals are optimization effort, not task runs. No unsuccessful task costs
were omitted (none occurred). Child startup, setup, scoring and cleanup are
included in end-to-end times; step totals are a nested breakdown, not added
again. Per-run ceilings were eight activations, 12,000 fixture token units and
2,000 ms, with a 60-second watchdog. Observed maxima were
4 activations, 0 tokens and
714.592 ms; no ceiling or watchdog fired.

Additional phase wall times, kept separate from summed run costs:

- Binding verification: 153.287 ms.
- Search generation/validation: 2.027 ms.
- Search wall time including development scoring: 42779.147 ms.
- Control construction including support enumeration: 14.978 ms.
- Held-out scoring wall time: 25781.599 ms.
- Bootstrap analysis and analysis-file write: 2.497 ms.
- Entire one-shot study: 68735.237 ms.

Search/held-out wall times include bookkeeping and are not added again to
run totals. Binding, control and analysis costs remain disclosed separately.
Authoring, inspection, test execution and documentation effort are unmeasured;
they are never claimed zero or amortized away.

## Deviations, limitations and retained evidence

Execution deviation: npm run build:cli overlapped early development scoring
(build log ended 07:04:19.790 UTC, before winner freeze and held-out scoring).
Competing CPU/I/O may affect the time tie-break that selected the winner.
All outcomes were retained. Times are observations, with no timing or cost
superiority claim. No study run or control generation was repeated to repair
this limitation. The dated notes document this deviation separately; neither
plan was edited.

The small synthetic set shares generation recipes and has no investigator
blinding. Algorithmic held-out separation does not establish real-world unseen
performance. The search only changes redundant forward edges; equal success
and activations here do not disprove topology optimization elsewhere. One
random graph is a small control sample, and the draw cap left support unfilled.
The 95% intervals describe only these authored case groups. No offline result
authorizes runtime or shipped-flow optimization.

Machine-readable evidence is at
`$AIWG_ROOT/tools/eval/datasets/topology-search-4612-results/`:

- bindings.json: verified original content bindings and exact cohort membership.
- development.jsonl and held-out.jsonl: every raw EvalResult, checks, failures,
  report text, metrics, attempt ledger, runtime evidence, traces and resources.
- attempts.jsonl: one pre-invocation record per attempted phase/arm/group.
- search.json: every proposal/disposition, graph summary, rank and search cost.
- winner.json and controls.json: dated freezes, exact edges, proposal history,
  support, rejection counts and construction cost.
- analysis.json: all case-paired differences, intervals, summaries and decision.
- costs.json: all measured study phases and aggregate resource observations.

These are local content commitments, not independently authenticated timestamps
or independently verified claims. The minimal runner has separate synthetic
mechanics tests and uses the existing corpus fixture adapter unchanged.
