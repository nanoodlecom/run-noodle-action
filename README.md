# run-noodle-action

**Run a saved [nanoodle](https://nanoodle.com) workflow in your CI pipeline.**
Design a graph visually in the nanoodle editor, commit the `noodle-graph.json`,
and this GitHub Action runs it against the [NanoGPT](https://nano-gpt.com) API —
generate the release jingle, the OG image, or the changelog art right from a
workflow.

Wraps the [`nanoodle` CLI](https://github.com/nanoodlecom/nanoodle-js)
(`npx nanoodle run`), pinned to an exact version.

Over a bare `npx nanoodle run` step, this action passes your API key to the
CLI only via the child process environment (never argv or logs), pins the CLI
to an exact version you control, and exposes typed step outputs (`cost-usd`,
`out-dir`, `result-json`). Not in CI? Run graphs directly with
[nanoodle-js](https://github.com/nanoodlecom/nanoodle-js) (Node) or
[nanoodle-py](https://github.com/nanoodlecom/nanoodle-py) (Python).

## Inspect the example before a paid run

[The included workflow](examples/noodle-graph.json) turns a short idea into
a detailed prompt, then generates one 2K image. In a local checkout run
`npx nanoodle inspect examples/noodle-graph.json`. Check the `Text` input
and `Image` output. This makes no model requests.

The workflow below **spends NanoGPT credit**. Start with a manual trigger.
Replace the input and check the image against your description before using
it. To try the format without model calls, [download the greeting](https://nanoodle.com/guide/greeting.json)
and run `npx nanoodle run greeting.json` locally.

## Usage

```yaml
name: release art
on:
  workflow_dispatch:      # manual button — recommended (each run costs money)

jobs:
  generate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - id: noodle
        uses: nanoodlecom/run-noodle-action@v1
        with:
          graph: art/noodle-graph.json
          api-key: ${{ secrets.NANOGPT_API_KEY }}
          inputs: |
            Text=release ${{ github.ref_name }} poster, bold, celebratory

      - uses: actions/upload-artifact@v4
        with:
          name: release-art
          path: ${{ steps.noodle.outputs.out-dir }}
```

See [.github/workflows/demo.yml](.github/workflows/demo.yml) for a runnable
example (workflow_dispatch only, for the same reason).

### Run straight from a share link

No file to commit — paste the link the editor's **Share** button gives you
into `graph:` and CI runs that pipeline. A full URL, a short link, or a bare
`#g=`/`#j=`/`#a=` fragment all work (needs `nanoodle-version >= 0.2.0`).

```yaml
      - id: noodle
        uses: nanoodlecom/run-noodle-action@v1
        with:
          graph: https://nanoodle.com/#g=H4sIAAAA...   # your share link
          api-key: ${{ secrets.NANOGPT_API_KEY }}
          inputs: |
            Text=release ${{ github.ref_name }} poster, bold, celebratory
```

Direct `#g=`/`#j=`/`#a=` links decode locally with no extra network hop;
da.gd/TinyURL short links are followed to find the underlying fragment.

### The flow

1. Design and test your workflow at [nanoodle.com](https://nanoodle.com) —
   pick your models there too.
2. Hit save; download `noodle-graph.json`.
3. Commit the JSON to your repo.
4. Point this action at it. `npx nanoodle inspect your-graph.json` (offline,
   free) shows the input and setting keys the graph accepts.

### Secrets setup

Add your NanoGPT API key as a repository secret named `NANOGPT_API_KEY`
(repo → Settings → Secrets and variables → Actions). Pass it via
`api-key: ${{ secrets.NANOGPT_API_KEY }}`. The action hands the key to the
CLI through an environment variable only — it never appears in the command
line or the logs.

## Inputs

| input | required | default | description |
|---|---|---|---|
| `graph` | yes | — | The graph to run — either a path to a saved `noodle-graph.json` in your repo, **or a nanoodle share link** (a full `https://` share URL, a da.gd/TinyURL short link, or a bare `#g=`/`#j=`/`#a=` fragment). Requires `nanoodle-version >= 0.2.0`. |
| `api-key` | yes | — | NanoGPT API key — pass `${{ secrets.NANOGPT_API_KEY }}`. |
| `inputs` | no | `""` | Workflow inputs, one `KEY=VALUE` per line. Blank lines and `#` comments are skipped. `@path` values read files, same as the CLI. |
| `set` | no | `""` | Setting overrides, one `node.setting=value` per line (e.g. `n3.model=flux-dev`). |
| `out-dir` | no | `nanoodle-out` | Where media outputs and the result JSON are written. |
| `timeout-ms` | no | — | Positive integer milliseconds (maximum 2147483647), covering package resolution, graph loading, execution and media saving. Termination allows up to five additional seconds before forced shutdown. |
| `nanoodle-version` | no | `0.4.0` | Exact CLI version to run — pinned, never floating. Share-link graphs need `>= 0.2.0`; local media nodes need `>= 0.4.0`. |

## Outputs

| output | description |
|---|---|
| `out-dir` | Directory with saved media outputs plus `nanoodle-result.json`. |
| `cost-usd` | Total run cost in USD as reported by NanoGPT (a floor if any call omitted a price). |
| `result-json` | Path to the machine-readable result: outputs, cost, per-node statuses. |

Media outputs are saved into `out-dir` named after their output key
(`Image.jpg`, `Song.mp3`, ...). Text outputs appear in the result JSON.

Each invocation clears the previous `nanoodle-result.json` before launching the
CLI. Only a valid JSON run summary publishes outputs. Valid partial results are
saved even when the CLI fails; early failures or forced cancellation may leave
no summary. Other files in `out-dir` are retained, so use a fresh directory if
you need an artifact containing only this invocation's media.

The action makes one CLI attempt and never automatically retries a failed or
cancelled run. Re-running a workflow may repeat paid nodes. On POSIX runners,
cancellation and timeouts stop the whole npx process group; a CLI that exits
successfully while handling cancellation still produces a failed action step.
The offline suite exercises this lifecycle on Linux.

See [the state-machine audit](docs/state-machines.md) for the lifecycle inventory
and regression coverage.

## Limitations

- **Feed-forward DAGs only** — that is all nanoodle graphs are; there are no
  loops or agents.
- **Some local media nodes need ffmpeg.** With the default nanoodle 0.4.0,
  local media nodes (`resize`, `vframes`, `combine`, `soundtrack`, `trim`,
  `extractaudio`) run headlessly: the CLI prefers a pure-JS path that matches
  the browser (lossless mp4 remux, PCM-WAV trim, PNG resize) and falls back
  to `ffmpeg` on `PATH` for everything else. ffmpeg is a soft dependency —
  if a node needs it and it's missing, the CLI fails with a clear error. On
  runners without it, add a step like `sudo apt-get install -y ffmpeg` before
  this action. See the
  [nanoodle-js docs](https://github.com/nanoodlecom/nanoodle-js#supported-nodes).
- **Graphs must have models set.** The editor writes the models you chose
  into the JSON when you save — pick models in the editor before downloading,
  or override with `set:` (e.g. `n3.model=flux-dev`).
- Each run spends NanoGPT balance; a failed run may still have spent on the
  nodes that completed (partial results and per-node costs are in the result
  JSON, and the step fails).

## Releases

Bump `ACTION_VERSION` in the pull request when changing the action runtime.
After the offline tests pass on `main`, CI publishes the versioned GitHub
Release at the tested commit and advances `v1` to that same commit. Merges
that preserve the released runtime and version leave existing tags pinned.

If publishing is interrupted, rerun the failed job while the tested commit
is current. The job verifies any version tag created by the previous run
before continuing. It advances `v1` only if that ref still has the value it
checked. A versioned tag also lets consumers opt into a fixed release.

GitHub Marketplace listing is a separate publication step.

## License

MIT — see [LICENSE](LICENSE). Not affiliated with NanoGPT. Build workflows at
[nanoodle.com](https://nanoodle.com).
