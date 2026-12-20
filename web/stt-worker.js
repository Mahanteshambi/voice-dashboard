// Speech-to-text Web Worker: Silero VAD finds the end of each utterance, then
// Moonshine (base, ONNX) transcribes it. Everything runs in the browser.
// Models download once from Hugging Face and are cached by the browser.
// Adapted from huggingface/transformers.js-examples (moonshine-web), Apache-2.0.
import { AutoModel, Tensor, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js";

const SAMPLE_RATE = 16000;
const SPEECH_THRESHOLD = 0.3;      // above this, a chunk is speech
const EXIT_THRESHOLD = 0.1;        // while speaking, below this, a chunk is silence
const MIN_SILENCE_MS = 400;        // this much silence ends an utterance
const SPEECH_PAD_SAMPLES = 80 * 16;
const MIN_SPEECH_SAMPLES = 250 * 16;
const MAX_SAMPLES = 30 * SAMPLE_RATE;
const MAX_PREV = Math.ceil(SPEECH_PAD_SAMPLES / 512);

async function supportsWebGPU() {
  try {
    return !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

const post = (msg) => self.postMessage(msg);
const device = (await supportsWebGPU()) ? "webgpu" : "wasm";
post({ type: "status", status: "loading", message: `Loading speech models (${device})...` });

const progress = (p) => {
  if (p.status === "progress" && p.file?.endsWith(".onnx")) {
    post({ type: "progress", file: p.file, progress: p.progress });
  }
};

let vadModel, transcriber;
try {
  vadModel = await AutoModel.from_pretrained("onnx-community/silero-vad", {
    config: { model_type: "custom" },
    dtype: "fp32",
    progress_callback: progress,
  });
  const dtype = device === "webgpu"
    ? { encoder_model: "fp32", decoder_model_merged: "q4" }
    : { encoder_model: "fp32", decoder_model_merged: "q8" };
  transcriber = await pipeline("automatic-speech-recognition", "onnx-community/moonshine-base-ONNX", {
    device, dtype, progress_callback: progress,
  });
  await transcriber(new Float32Array(SAMPLE_RATE)); // warm up / compile shaders
} catch (error) {
  post({ type: "error", message: String(error?.message || error) });
  throw error;
}
post({ type: "status", status: "ready", message: `Ready (${device})`, device });

let chain = Promise.resolve(); // transformers.js runs one inference at a time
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

function reset(offset = 0) {
  buffer.fill(0, offset);
  pointer = offset;
  recording = false;
  postSpeech = 0;
}

async function dispatch(overflow) {
  const detectedAt = Date.now(); // end of speech, after the silence window
  const audio = buffer.slice(0, pointer + SPEECH_PAD_SAMPLES);
  const prevLen = prev.reduce((a, b) => a + b.length, 0);
  const padded = new Float32Array(prevLen + audio.length);
  let o = 0;
  for (const b of prev) { padded.set(b, o); o += b.length; }
  padded.set(audio, o);
  if (overflow) buffer.set(overflow, 0);
  reset(overflow?.length ?? 0);
  post({ type: "status", status: "transcribing", message: "Transcribing..." });
  const t = performance.now();
  const { text } = await (chain = chain.then(() => transcriber(padded)));
  post({
    type: "output",
    text: text.trim(),
    detectedAt,
    sttMs: Math.round(performance.now() - t),
    silenceMs: MIN_SILENCE_MS,
    audioMs: Math.round((padded.length / SAMPLE_RATE) * 1000),
  });
  post({ type: "status", status: "ready", message: "Listening" });
}

self.onmessage = async ({ data }) => {
  if (data.type === "reset") { reset(); prev = []; return; }
  const chunk = data.buffer;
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
    if (!recording) post({ type: "status", status: "speaking", message: "Hearing you..." });
    recording = true;
    postSpeech = 0;
    return;
  }
  postSpeech += chunk.length;
  if (postSpeech < MIN_SILENCE_MS * 16) return;
  if (pointer < MIN_SPEECH_SAMPLES) { reset(); post({ type: "status", status: "ready", message: "Listening" }); return; }
  dispatch();
};
