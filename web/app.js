// Voice page: mic -> STT worker -> local router -> dbt Charts board (iframe).
import { route, apply, toQuery } from "./router.js";

const $ = (id) => document.getElementById(id);
const els = {
  mic: $("mic"), micLabel: $("mic-label"), status: $("status"), form: $("type-form"),
  input: $("type-input"), chips: $("chips"), board: $("board"), boardWrap: document.querySelector(".board"),
  log: $("log"), examples: $("examples"), undo: $("undo"), reset: $("reset"),
};

const EXAMPLES = [
  "drill into Europe", "zoom into Germany", "break it down by segment", "only 1995",
  "third quarter by month", "manufacturer two", "drill down", "shipped by truck",
  "urgent orders", "zoom out", "go back", "reset everything", "why did revenue drop in 1998?",
];

const LABELS = {
  region: "Region", nation: "Nation", segment: "Segment", manufacturer: "Manufacturer",
  brand: "Brand", part_type: "Part type", ship_mode: "Ship mode", priority: "Priority",
  year: "Year", quarter: "Quarter", month: "Month", customer: "Customer",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const show = (k, v) => (k === "quarter" ? `Q${v}` : k === "month" ? MONTHS[v - 1] : String(v));

let config;
let state;
const history = [];
let pendingEntry = null; // log entry waiting for the board to load

// ---------- board ----------
function renderChips() {
  els.chips.replaceChildren();
  for (const [k, v] of Object.entries(state.vars)) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = `${LABELS[k]}: ${show(k, v)}`;
    const x = document.createElement("button");
    x.textContent = "×";
    x.title = `Clear ${LABELS[k].toLowerCase()}`;
    x.addEventListener("click", () => commit({ type: "update", set: {}, clear: [k] }, `clear ${LABELS[k].toLowerCase()}`, null));
    chip.append(x);
    els.chips.append(chip);
  }
  const b = document.createElement("span");
  b.className = "chip breakdown";
  b.textContent = `Breakdown: ${LABELS[state.breakdown]}`;
  els.chips.append(b);
}

function loadBoard() {
  els.boardWrap.classList.add("loading");
  els.board.src = `${config.boardUrl}?${toQuery(state)}`;
  renderChips();
}

els.board.addEventListener("load", () => {
  els.boardWrap.classList.remove("loading");
  if (!pendingEntry) return;
  const { entry, t0, timing } = pendingEntry;
  pendingEntry = null;
  timing.boardMs = Math.round(performance.now() - t0);
  writeTiming(entry, timing);
});

// ---------- log ----------
function addLog(said, kind, detail) {
  const li = document.createElement("li");
  const k = document.createElement("div");
  k.className = `kind ${kind}`;
  k.textContent = kind;
  const s = document.createElement("div");
  s.className = "said";
  s.textContent = `“${said}”`;
  li.append(k, s);
  if (detail) {
    const c = document.createElement("code");
    c.textContent = detail;
    li.append(c);
  }
  els.log.prepend(li);
  return li;
}

function writeTiming(li, t) {
  const parts = [];
  if (t.sttMs !== undefined) parts.push(`speech→text ${t.sttMs} ms`);
  parts.push(`route ${t.routeMs < 1 ? "<1" : t.routeMs} ms`);
  if (t.boardMs !== undefined) parts.push(`board ${t.boardMs} ms`);
  if (t.detectedAt !== undefined && t.boardMs !== undefined) {
    parts.push(`total ${Date.now() - t.detectedAt} ms after your pause`);
  }
  let el = li.querySelector(".timing");
  if (!el) {
    el = document.createElement("div");
    el.className = "timing";
    li.append(el);
  }
  el.textContent = parts.join(" · ");
}

// ---------- commands ----------
function commit(action, said, timing) {
  const t0 = performance.now();
  let next;
  if (action.type === "undo") {
    next = history.pop();
    if (!next) {
      addLog(said, "nothing to undo");
      return;
    }
  } else {
    next = apply(state, action, config.vocab, config.initial);
  }
  const same = JSON.stringify(next) === JSON.stringify(state);
  const entry = addLog(said, same ? "no change" : "applied", JSON.stringify(action));
  if (same) {
    if (timing) writeTiming(entry, timing);
    return;
  }
  if (action.type !== "undo") history.push(state);
  state = next;
  pendingEntry = { entry, t0, timing: timing || { routeMs: 0 } };
  loadBoard();
}

function handle(text, sttTiming = {}) {
  const said = text.trim();
  if (!said) return;
  const t = performance.now();
  const action = route(said, config.vocab);
  const timing = { ...sttTiming, routeMs: Math.round((performance.now() - t) * 10) / 10 };
  if (action.type === "question") {
    const li = addLog(said, "question", "Open questions go to the LLM in slice 2. The board is unchanged.");
    writeTiming(li, timing);
    return;
  }
  if (action.type === "unknown") {
    const li = addLog(said, "not a command", "I didn't find a filter or breakdown in that. The board is unchanged.");
    writeTiming(li, timing);
    return;
  }
  commit(action, said, timing);
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  handle(els.input.value);
  els.input.value = "";
});
els.undo.addEventListener("click", () => commit({ type: "undo" }, "undo", null));
els.reset.addEventListener("click", () => commit({ type: "reset" }, "reset", null));

for (const ex of EXAMPLES) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.textContent = ex;
  b.addEventListener("click", () => handle(ex));
  li.append(b);
  els.examples.append(li);
}

// ---------- speech ----------
let worker;
let audio = null; // {stream, ctx, node}
let ready = false;

function setStatus(text) {
  els.status.textContent = text;
}

function startWorker() {
  worker = new Worker(new URL("./stt-worker.js", import.meta.url), { type: "module" });
  const progress = {};
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      progress[data.file] = data.progress;
      const vals = Object.values(progress);
      const pct = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
      setStatus(`Downloading speech models... ${pct}% (first run only)`);
    } else if (data.type === "status") {
      if (data.status === "ready") {
        ready = true;
        els.mic.disabled = false;
        setStatus(audio ? "Listening. Say a command." : `Speech ready (${data.device || "local"}). Press Start or space.`);
      } else setStatus(data.message);
      els.mic.classList.toggle("speaking", data.status === "speaking");
    } else if (data.type === "output") {
      if (data.text) handle(data.text, { sttMs: data.sttMs, detectedAt: data.detectedAt });
    } else if (data.type === "error") {
      setStatus(`Speech models failed to load: ${data.message}. Typing still works.`);
    }
  };
  worker.onerror = (e) => setStatus(`Speech models could not load (${e.message || "check your network or the browser console"}). Typing still works.`);
}

async function startMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true },
  });
  const ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
  await ctx.audioWorklet.addModule(new URL("./audio-processor.js", import.meta.url));
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "chunk-processor", {
    numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1,
    channelCountMode: "explicit", channelInterpretation: "discrete",
  });
  node.port.onmessage = ({ data }) => worker.postMessage({ buffer: data.buffer });
  source.connect(node);
  audio = { stream, ctx, node };
}

function stopMic() {
  if (!audio) return;
  audio.stream.getTracks().forEach((t) => t.stop());
  audio.node.disconnect();
  audio.ctx.close();
  audio = null;
  worker.postMessage({ type: "reset" });
}

async function toggleMic() {
  if (!ready) return;
  if (audio) {
    stopMic();
    els.mic.setAttribute("aria-pressed", "false");
    els.micLabel.textContent = "Start listening";
    setStatus("Paused. Press Start or space.");
    return;
  }
  try {
    await startMic();
    els.mic.setAttribute("aria-pressed", "true");
    els.micLabel.textContent = "Stop listening";
    setStatus("Listening. Say a command.");
  } catch (e) {
    setStatus(`Microphone unavailable: ${e.message}`);
  }
}

els.mic.addEventListener("click", toggleMic);
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && document.activeElement !== els.input) {
    e.preventDefault();
    toggleMic();
  }
});

// ---------- start ----------
config = await (await fetch("/api/config")).json();
state = structuredClone(config.initial);
loadBoard();
els.mic.disabled = true;
startWorker();
