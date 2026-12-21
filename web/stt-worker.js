// Speech-to-text Web Worker. Everything runs in the browser; models download
// once from Hugging Face and are cached.
//
// Two ways audio arrives:
//   - hold-to-talk: the page sends the whole utterance ({type: "utterance"})
//   - hands-free:   the page streams 512-sample chunks ({type: "chunk"}) and
//                   Silero VAD decides where each utterance ends
//
// VAD logic adapted from huggingface/transformers.js-examples (moonshine-web), Apache-2.0.
import { AutoModel, Tensor, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js";

/** Speech models, best accuracy first. Pick one with ?stt=<key> on the page URL. */
const MODELS = {
  "whisper-small": { id: "onnx-community/whisper-small.en", label: "Whisper small.en" },
  "whisper-base": { id: "Xenova/whisper-base.en", label: "Whisper base.en" },
  moonshine: { id: "onnx-community/moonshine-base-ONNX", label: "Moonshine base" },
};
const FALLBACK = ["whisper-small", "whisper-base", "moonshine"];

// Whisper invents these on silence or noise; drop them.
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.+|\[.*\]|\(.*\))$/i;

const SAMPLE_RATE = 16000;
const SPEECH_THRESHOLD = 0.3;
const EXIT_THRESHOLD = 0.1;
const MIN_SILENCE_MS = 400;
const SPEECH_PAD_SAMPLES = 80 * 16;
const MIN_SPEECH_SAMPLES = 250 * 16;
const MAX_SAMPLES = 30 * SAMPLE_RATE;
const MAX_PREV = Math.ceil(SPEECH_PAD_SAMPLES / 512);

const post = (msg) => self.postMessage(msg);

async function supportsWebGPU() {
  try {
    return !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

let device;
let transcriber;
let vadModel = null;
let chain = Promise.resolve(); // one inference at a time

const progress = (p) => {
  if (p.status === "progress" && p.file?.endsWith(".onnx")) {
    post({ type: "progress", file: p.file, progress: p.progress });
  }
};

async function loadTranscriber(wanted) {
  const order = [wanted, ...FALLBACK.filter((k) => k !== wanted)].filter((k) => MODELS[k]);
  let lastError;
  for (const key of order) {
    const { id, label } = MODELS[key];
    post({ type: "status", status: "loading", message: `Loading ${label} (${device})...` });
    try {
      const dtype = device === "webgpu"
        ? { encoder_model: "fp32", decoder_model_merged: "q4" }
        : { encoder_model: "fp32", decoder_model_merged: "q8" };
      const t = await pipeline("automatic-speech-recognition", id, { device, dtype, progress_callback: progress });
      await t(new Float32Array(SAMPLE_RATE)); // warm up / compile shaders
      return { t, key, label };
    } catch (error) {
      lastError = error;
      post({ type: "warn", message: `${label} failed to load: ${error?.message || error}` });
    }
  }
  throw lastError;
}

async function loadVad() {
  if (vadModel) return;
  vadModel = await AutoModel.from_pretrained("onnx-community/silero-vad", {
    config: { model_type: "custom" }, dtype: "fp32", progress_callback: progress,
  });
}

async function transcribe(audio, detectedAt) {
  post({ type: "status", status: "transcribing", message: "Transcribing..." });
  const t = performance.now();
  const { text } = await (chain = chain.then(() => transcriber(audio)));
  const clean = text.trim();
  post({
    type: "output",
    text: HALLUCINATIONS.test(clean) ? "" : clean,
    detectedAt,
    sttMs: Math.round(performance.now() - t),
    audioMs: Math.round((audio.length / SAMPLE_RATE) * 1000),
  });
  post({ type: "status", status: "ready" });
}

// ---------- hands-free (VAD) ----------
const buffer = new Float32Array(MAX_SAMPLES);
let pointer = 0;
let recording = false;
let postSpeech = 0;
let prev = [];
const sr = new Tensor("int64", [SAMPLE_RATE], []);
let state = new Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);

async function isSpeech(chunk) {
  const input = new Tensor("float32", chunk, [1, chunk.length]);
  const { stateN, output } = await (chain = chain.then(() => vadModel({ input, sr, state })));
  state = stateN;
  const p = output.data[0];
  return p > SPEECH_THRESHOLD || (recording && p >= EXIT_THRESHOLD);
}

function resetVad(offset = 0) {
  buffer.fill(0, offset);
  pointer = offset;
  recording = false;
  postSpeech = 0;
}

function dispatch(overflow) {
  const detectedAt = Date.now();
  const audio = buffer.slice(0, pointer + SPEECH_PAD_SAMPLES);
  const prevLen = prev.reduce((a, b) => a + b.length, 0);
  const padded = new Float32Array(prevLen + audio.length);
  let o = 0;
  for (const b of prev) { padded.set(b, o); o += b.length; }
  padded.set(audio, o);
  if (overflow) buffer.set(overflow, 0);
  resetVad(overflow?.length ?? 0);
  transcribe(padded, detectedAt);
}

async function onChunk(chunk) {
  if (!vadModel) return;
  const was = recording;
  const speech = await isSpeech(chunk);
  if (!was && !speech) {
    if (prev.length >= MAX_PREV) prev.shift();
    prev.push(chunk);
    return;
  }
  const remaining = buffer.length - pointer;
  if (chunk.length >= remaining) {
    buffer.set(chunk.subarray(0, remaining), pointer);
    pointer += remaining;
    dispatch(chunk.subarray(remaining));
    return;
  }
  buffer.set(chunk, pointer);
  pointer += chunk.length;
  if (speech) {
    if (!recording) post({ type: "status", status: "speaking" });
    recording = true;
    postSpeech = 0;
    return;
  }
  postSpeech += chunk.length;
  if (postSpeech < MIN_SILENCE_MS * 16) return;
  if (pointer < MIN_SPEECH_SAMPLES) { resetVad(); post({ type: "status", status: "ready" }); return; }
  dispatch();
}

// ---------- messages ----------
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      device = (await supportsWebGPU()) ? "webgpu" : "wasm";
      const loaded = await loadTranscriber(data.model || (device === "webgpu" ? "whisper-small" : "whisper-base"));
      transcriber = loaded.t;
      post({ type: "status", status: "ready", device, model: loaded.label, modelKey: loaded.key });
    } else if (data.type === "handsfree") {
      if (data.on) {
        post({ type: "status", status: "loading", message: "Loading voice activity detector..." });
        await loadVad();
        post({ type: "status", status: "ready" });
      }
      resetVad();
      prev = [];
    } else if (data.type === "chunk") {
      await onChunk(data.buffer);
    } else if (data.type === "utterance") {
      if (data.audio.length < MIN_SPEECH_SAMPLES) {
        post({ type: "status", status: "ready", message: "Too short. Hold the key while you speak." });
        return;
      }
      await transcribe(data.audio, data.releasedAt);
    }
  } catch (error) {
    post({ type: "error", message: String(error?.message || error) });
  }
};
