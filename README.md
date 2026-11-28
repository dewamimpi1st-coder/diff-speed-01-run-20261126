# diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/dewamimpi1st-coder/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/dewamimpi1st-coder/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun's own makefun-diff 1.0.0: it answers exactly as
the reference does on every case — same edit script, same patch — but runs
the greedy Myers search on interned line ids with typed arrays and minimal
allocation, so it is several times faster on large texts. `solve.js` holds the
diff (`run(input)` returns makefun-diff's patch for one case's `{ old, new }`);
`main.ts` is the program the harness runs: it reads every case from
`MAKEFUN_INPUT_DIR` and writes the answers to
`MAKEFUN_OUTPUT_DIR/answers.json`, one JSON string per case, in case order.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=a23jzwmt&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>

Referral: https://make.fun/r/a23jzwmt
