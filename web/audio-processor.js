// AudioWorklet: forwards 512-sample mono chunks (16 kHz) to the main thread.
// Adapted from huggingface/transformers.js-examples (moonshine-web), Apache-2.0.
const CHUNK = 512;
let pointer = 0;
let chunk = new Float32Array(CHUNK);

class ChunkProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const n = Math.min(CHUNK - pointer, input.length - offset);
      chunk.set(input.subarray(offset, offset + n), pointer);
      pointer += n;
      offset += n;
      if (pointer === CHUNK) {
        this.port.postMessage({ buffer: chunk });
        chunk = new Float32Array(CHUNK);
        pointer = 0;
      }
    }
    return true;
  }
}

registerProcessor("chunk-processor", ChunkProcessor);
