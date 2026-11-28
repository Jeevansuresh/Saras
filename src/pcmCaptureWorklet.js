// AudioWorklet that turns live mic audio into 16 kHz mono PCM16 chunks of
// 50 ms (800 samples), the format AssemblyAI's streaming API expects.
// Downsampling averages the input samples that fall into each output sample
// (a simple box filter), which is plenty for speech.

const targetSampleRate = 16000;
const samplesPerChunk = 800; // 50 ms at 16 kHz

class PCMCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.inputSamplesPerOutputSample = sampleRate / targetSampleRate;
    this.fractionalInputPosition = 0;
    this.runningSampleSum = 0;
    this.runningSampleCount = 0;
    this.outputChunk = new Int16Array(samplesPerChunk);
    this.outputChunkIndex = 0;
    this.squaredSampleSum = 0;
  }

  process(inputs) {
    const monoInputChannel = inputs[0] && inputs[0][0];
    if (!monoInputChannel) return true;

    for (let inputIndex = 0; inputIndex < monoInputChannel.length; inputIndex++) {
      this.runningSampleSum += monoInputChannel[inputIndex];
      this.runningSampleCount += 1;
      this.fractionalInputPosition += 1;

      if (this.fractionalInputPosition >= this.inputSamplesPerOutputSample) {
        this.fractionalInputPosition -= this.inputSamplesPerOutputSample;
        const averagedSample = Math.max(-1, Math.min(1, this.runningSampleSum / this.runningSampleCount));
        this.runningSampleSum = 0;
        this.runningSampleCount = 0;

        this.outputChunk[this.outputChunkIndex++] = averagedSample < 0 ? averagedSample * 0x8000 : averagedSample * 0x7fff;
        this.squaredSampleSum += averagedSample * averagedSample;

        if (this.outputChunkIndex === samplesPerChunk) {
          const rootMeanSquareLevel = Math.sqrt(this.squaredSampleSum / samplesPerChunk);
          const completedChunk = this.outputChunk;
          this.port.postMessage({ pcm16Buffer: completedChunk.buffer, level: rootMeanSquareLevel }, [completedChunk.buffer]);
          this.outputChunk = new Int16Array(samplesPerChunk);
          this.outputChunkIndex = 0;
          this.squaredSampleSum = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture-processor", PCMCaptureProcessor);
