# twice

Skips a CI job only when GitHub's own record shows that job already passed on the same files. First it replays your past CI runs, so you see what it would have saved and where it would have been wrong before you turn it on.

*Early version. The replay has run on real CI history. The action runs on this repository's own CI, and nowhere else yet.*

## Replay your own history first

```
twice replay owner/repo --dir ./clone --days 90 --jobs jobs.yml
```

It reads past runs with `gh` and files from a local clone, works out which files each run really tested, and applies the skip rule in order. It changes nothing on GitHub (it adds `refs/twice/*` to your local clone). You get:

- the minutes it would have saved, on pull requests and after the merge
- every skip that disagreed with what really happened, sorted into "same code, so the test is flaky" and "your file list has a hole"

## Then turn it on

```yaml
jobs:
  twice:
    runs-on: ubuntu-latest
    permissions: { actions: read, contents: read }
    outputs:
      rust: ${{ steps.t.outputs.rust }}
      web: ${{ steps.t.outputs.web }}
    steps:
      - id: t
        uses: Frostn1/twice@main
        with:
          dry-run: true        # reports only. Remove it when you trust it
          jobs: |
            rust: ['**', '!web/**', '!docs/**']
            web:                # no list: every file counts

  rust:
    needs: twice
    if: ${{ !cancelled() && needs.twice.outputs.rust != 'skip' }}
    # ...
```

Keep `!cancelled()` in the `if`. Without it GitHub skips the job when `twice` itself breaks, and a skipped job counts as passed.

## Rust: only the tests a change can reach

In a Cargo workspace one slow crate can be most of the job. This step goes inside the test job, after the checkout:

```yaml
  rust:
    permissions: { actions: read, contents: read }
    steps:
      - uses: actions/checkout@v4
      - uses: Frostn1/twice/cargo@main
        with:
          dry-run: true
      - run: cargo test --workspace --config "$TWICE_CARGO"
```

Cargo still builds everything, so a change that breaks another crate's build is always caught. Only running a crate's tests is skipped, by the same rule as a job, when all of this is the same as in a run that passed:

- the crate's own folder, and the folders of the crates it uses (without their `tests/`, `benches/` and `examples/`). A crate that is listed as a dependency but never named in the source doesn't count, because Rust doesn't link it
- files outside it that its sources point at with `../`, such as `include_str!("../../schema.json")`
- the exact versions of the packages it is built from, in `Cargo.lock`
- the root `Cargo.toml`, every crate's list of dependencies, the toolchain file, `.cargo/`, this workflow, `.github/actions/`, and any script the job names

A crate that looks around in a way that can't be followed, such as `join("..")`, counts every file in the repository. Doc tests always run.

It can't see a test that reaches a file outside its crate through a path it builds from pieces or from the environment, or one that depends on the machine.

## The rule

A job is skipped when an earlier run of the same workflow, in this repository, had

1. every file in the job's list identical, plus everything in `.github/`, compared by content, with none added or removed
2. that job finished green, all its matrix legs, less than 7 days ago
3. no run where the same job failed on those same files

On a pull request it compares what GitHub really tests, which is your branch merged into the base branch. That is why it can reuse the pull request's result on main after the merge, and why it doesn't when main moved in between. A job that passed can be reused even if another job in the same run failed.

What it remembers is one tiny cache entry per job and run, named after the files. It needs no artifact storage, so it works on a private repository that is out of it. GitHub drops cache entries nobody used for 7 days, so a longer `max-age-days` does nothing.

It runs the job whenever it can't tell: GitHub doesn't answer, the repository is too big to list, the job's name can't be matched, or the list matches no files. It also always runs

- re-runs, scheduled runs and runs started by hand
- deploy, publish and release jobs, and anything with an `environment`
- a job that another job waits for, because GitHub would skip that one too
- a job with `continue-on-error`
- a job whose steps look at the event or branch, unless the earlier pass was the same kind of event
- anything vouched for by a fork, or by a branch that changed the workflow file

## What it can't see

- **Things outside the repository:** a package registry, the clock, the runner image, secrets. That is why a pass expires after 7 days. Keep a nightly run too, since scheduled runs always do everything.
- **A wrong file list:** if a job reads a file that isn't in its list, it can be skipped when it shouldn't. No list is the safe choice. The replay finds holes that already bit you, not ones that haven't yet.
- **Merge conflicts and lost commits:** the replay can't rebuild those runs and counts them as no saving.

## Not tested yet

The action runs on this repository's own small CI, on pushes to main. These have only run against a stand-in for GitHub (`test/action.test.mjs`): pull requests, reusing a pull request's pass on main, forks, matrix jobs and large repositories. Start with `dry-run: true`.

## Develop

`npm install`, `npm test`, `npm run build`. `src/core.mjs` holds the whole decision, and both the action and the replay use it.
