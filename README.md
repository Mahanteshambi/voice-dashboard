# voice-dashboard

Talk to your dashboard. Say "drill into Europe", "zoom into Germany" or "only 1995", and the board changes in under a second. Speech recognition and command routing run in your browser: no LLM, no cloud and no cost for simple commands.

![The voice page: filter chips at the top, the dbt Charts board in the middle, the command log on the right](docs/screenshot.png)

**Slice 1 of 3.** Voice filters, breakdowns and drill-downs work now. Open questions ("why did revenue drop in 1998?") are recognised and logged; slice 2 sends them to an LLM.

## Run it (macOS on Apple Silicon)

```bash
brew install uv            # if you don't have it
git clone https://github.com/Mahanteshambi/voice-dashboard
cd voice-dashboard
uv run voice-dashboard
```

The first run:

1. Generates the demo data (TPC-H scale 1, about 6M order lines) into `data/tpch.duckdb`. This takes about 10 seconds and needs no download beyond the Python packages.
2. Starts the dbt Charts board server on http://127.0.0.1:19410/sales/.
3. Opens the voice page on http://127.0.0.1:8765/.
4. Downloads the speech model (Whisper small.en, about 250 MB with WebGPU) from Hugging Face into the browser cache. This happens once, and the status line shows progress.

Then **hold the space bar (or the button) while you speak**, and let go when you're done. Allow the microphone the first time. You can also type commands in the box, or click the examples on the right.

Tick **Hands-free** to talk without holding a key: Silero VAD then decides where each command ends. It also picks up background talk, so hold-to-talk is the default.

Use Chrome for the fastest speech recognition (WebGPU). Other browsers fall back to WebAssembly, which is slower.

### Choosing the speech model

Add `?stt=` to the page URL:

| URL | Model | Notes |
| --- | --- | --- |
| http://127.0.0.1:8765/ | Whisper small.en | Default with WebGPU. Most accurate on names like "Germany". |
| http://127.0.0.1:8765/?stt=whisper-base | Whisper base.en | Smaller and faster; default without WebGPU. |
| http://127.0.0.1:8765/?stt=moonshine | Moonshine base | Fastest (about 0.1 s), but misheard short commands in testing. |

If a model fails to load, the page falls back to the next one and the status line says which model is in use.

Options: `uv run voice-dashboard --help` (ports, `--scale 0.1` for smaller data, `--rebuild`).

## What you can say

| Say | What happens |
| --- | --- |
| "drill into Europe", "zoom into Germany" | Filters, then breaks the chart down one level (region → nation → customer) |
| "only 1995", "third quarter", "March 1996" | Time filters (year → quarter → month) |
| "break it down by segment", "by brand", "monthly" | Changes the breakdown chart |
| "automobile segment", "manufacturer two", "brand two three" | Product and market filters (manufacturer → brand → part type) |
| "shipped by truck", "urgent orders", "low priority" | Shipping and priority filters |
| "clear the country", "all regions" | Removes filters |
| "drill down", "zoom out", "go back", "reset everything" | Navigation and undo |
| "why did revenue drop in 1998?" | Logged as a question for the LLM (slice 2) |

Every command shows its JSON action and its timing in the log: speech to text, routing, and board refresh.

## How it works

```
mic ─▶ AudioWorklet (16 kHz chunks), recorded while you hold the key
     ─▶ Web Worker: Whisper transcribes (Silero VAD finds the end in hands-free) [browser]
     ─▶ router.js: transcript → {"set": {"region": "Europe"}, "drill": true}    [browser, <1 ms]
     ─▶ iframe URL ?region=Europe&breakdown=nation
     ─▶ dct serve renders charts/sales.yml with those variables                 [local server]
```

- `charts/sales.yml` is the board, written in [dbt Charts](https://github.com/dbt-labs/dbt-charts) YAML + SQL. Every voice command just sets its variables, which `dct serve` reads from the URL.
- `web/router.js` is the local router: a keyword grammar built from the board's own values (`data/vocab.json`), with synonyms ("the UK", "automotive"), spoken numbers ("nineteen ninety five"), drill paths, and near-miss correction for place and segment names ("Germeny" → Germany).
- `web/stt-worker.js` runs speech recognition with [Transformers.js](https://github.com/huggingface/transformers.js).
- `src/voice_dashboard/` builds the data, starts `dct serve`, and serves the page.

The full spec, with architecture and sequence diagrams, is in the project's spec doc.

## Data

[TPC-H](https://www.tpc.org/tpch/) is a public, synthetic benchmark dataset with no real companies or people, generated locally with [tpchgen-cli](https://pypi.org/project/tpchgen-cli/). It is flattened into one `sales` table:

- Geography: region → nation → customer
- Product: manufacturer → brand → part type
- Time: 1992 to mid-1998, year → quarter → month
- Market segment, ship mode, order priority; revenue, quantity, discount and returns

TPC-H values are spread fairly evenly by design, so charts look flat. That's fine for testing navigation by voice; slice 2's "why" questions will want data with real trends.

## Tests

```bash
uv run --group dev pytest        # router phrases (needs Node: brew install node) + board validation
node --test tests/               # router phrases only
```

`tests/phrases.json` holds the voice phrases and the board state each one must produce. Add a line there when a phrase misroutes.

## Notes

- dbt Charts sends anonymous usage stats by default; this app sets `DO_NOT_TRACK=1`.
- dbt Charts is in beta (pinned to 0.13.0). Its YAML may change before 1.0.
- Changing a filter inside the board's own dropdowns works, but the voice page won't know about it. Use voice or the chips for now.

## Credits

The speech worker and audio worklet are adapted from [transformers.js-examples/moonshine-web](https://github.com/huggingface/transformers.js-examples/tree/main/moonshine-web) (Apache-2.0). dbt Charts is Apache-2.0, by dbt Labs.

License: Apache-2.0.
