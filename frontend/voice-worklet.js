class VoiceLine extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capture = false;
    this.frame = new Int16Array(320);
    this.written = 0;
    this.queue = [];
    this.spoken = null;
    this.cursor = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'capture') {
        this.capture = data.enabled;
        this.written = 0;
      } else if (data.type === 'reset') {
        this.queue = [];
        this.cursor = 0;
        this.spoken = null;
      } else {
        this.queue.push(data);
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0][0];
    for (let index = 0; index < output.length; index++) {
      if (this.capture && input) {
        const sample = Math.max(-1, Math.min(1, input[index] ?? 0));
        this.frame[this.written++] = sample < 0 ? sample * 32768 : sample * 32767;
        if (this.written === 320) {
          const buffer = this.frame.buffer;
          this.port.postMessage({ type: 'input', buffer, time: (currentFrame + index + 1) / sampleRate }, [buffer]);
          this.frame = new Int16Array(320);
          this.written = 0;
        }
      }
      while (this.queue[0]?.type === 'done') {
        this.port.postMessage({ type: 'finished', turn: this.queue.shift().turn });
        this.spoken = null;
      }
      const next = this.queue[0];
      if (!next) continue;
      if (this.spoken !== next.turn) {
        this.spoken = next.turn;
        this.port.postMessage({ type: 'played', turn: next.turn, time: (currentFrame + index) / sampleRate });
      }
      output[index] = next.samples[this.cursor++] / 32768;
      if (this.cursor === next.samples.length) {
        this.queue.shift();
        this.cursor = 0;
      }
    }
    return true;
  }
}
registerProcessor('voice-line', VoiceLine);
