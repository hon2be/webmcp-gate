// Frame numbers use the same clock as scheduled piano and band voices.
class TakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.used = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    const count = input?.length ?? 128;
    if (!this.used) this.first = currentFrame;
    if (input) this.buf.set(input, this.used);
    else this.buf.fill(0, this.used, this.used + count);
    this.used += count;
    if (this.used === this.buf.length) {
      this.port.postMessage({ frame: this.first, pcm: this.buf }, [
        this.buf.buffer,
      ]);
      this.buf = new Float32Array(2048);
      this.used = 0;
    }
    return true;
  }
}
registerProcessor("take-capture", TakeCapture);
