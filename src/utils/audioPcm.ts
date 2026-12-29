export const ASR_SAMPLE_RATE = 16000;

export function resamplePcm16k(input: Float32Array, inputRate: number): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0 || input.length === 0) return new Float32Array(0);
  if (Math.abs(inputRate - ASR_SAMPLE_RATE) < 1) return new Float32Array(input);
  const ratio = inputRate / ASR_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  if (ratio > 1) {
    for (let index = 0; index < outputLength; index += 1) {
      const start = Math.floor(index * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.ceil((index + 1) * ratio)));
      let sum = 0;
      for (let cursor = start; cursor < end; cursor += 1) sum += input[cursor];
      output[index] = sum / (end - start);
    }
    return output;
  }
  const last = input.length - 1;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const base = Math.floor(position);
    const fraction = position - base;
    const a = input[Math.min(base, last)] ?? 0;
    const b = input[Math.min(base + 1, last)] ?? a;
    output[index] = a + (b - a) * fraction;
  }
  return output;
}

export function mixAudioBufferToMono16k(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const channels = buffer.numberOfChannels;
  const mono = new Float32Array(length);
  if (channels >= 3) {
    // 5.1 mixes carry dialogue primarily in the centre channel.
    mono.set(buffer.getChannelData(2));
  } else if (channels === 2) {
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    for (let index = 0; index < length; index += 1) mono[index] = (left[index] + right[index]) * 0.5;
  } else if (channels >= 1) {
    mono.set(buffer.getChannelData(0));
  }
  return resamplePcm16k(mono, buffer.sampleRate);
}

export type PcmClip = {
  duration: number;
  sampleRate: number;
  samples: Float32Array;
  start: number;
};

/** Encodes 16 kHz mono float samples as a small PCM WAV file for the transcription API. */
export function encodeWavPcm16(samples: Float32Array, sampleRate = ASR_SAMPLE_RATE): ArrayBuffer {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  for (let index = 0; index < samples.length; index += 1) {
    const raw = Number.isFinite(samples[index]) ? samples[index] : 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(44 + index * 2, pcm, true);
  }
  return buffer;
}

export type CapturedPcmChunk = {
  data: Float32Array;
  end: number;
  start: number;
};

/**
 * Collects consecutive 16kHz mono chunks from live element audio so a clip can
 * be cut later with timestamps relative to the video timeline.
 */
export class LivePcmCapture {
  private chunks: CapturedPcmChunk[] = [];
  private keepSeconds = 55;

  addChunk(mediaStart: number, samples: Float32Array): void {
    if (!Number.isFinite(mediaStart) || samples.length === 0) return;
    const end = mediaStart + samples.length / ASR_SAMPLE_RATE;
    const previous = this.chunks[this.chunks.length - 1];
    if (previous && (mediaStart < previous.end - 0.5 || mediaStart > previous.end + 1.5)) {
      this.chunks = [];
    }
    this.chunks.push({ data: samples, end, start: mediaStart });
    while (this.chunks.length > 0 && mediaStart - this.chunks[0].start > this.keepSeconds) {
      this.chunks.shift();
    }
  }

  clear(): void {
    this.chunks = [];
  }

  getRange(): { end: number; start: number } | null {
    if (this.chunks.length === 0) return null;
    const start = this.chunks[0].start;
    const end = this.chunks[this.chunks.length - 1].end;
    return { start, end };
  }

  getClip(start: number, duration: number): PcmClip | null {
    if (this.chunks.length === 0) return null;
    const end = start + duration;
    const totalSamples = Math.round(duration * ASR_SAMPLE_RATE);
    const output = new Float32Array(totalSamples);
    const covered = new Uint8Array(totalSamples);
    let coveredCount = 0;
    for (const chunk of this.chunks) {
      if (chunk.end <= start || chunk.start >= end) continue;
      const chunkStartIndex = Math.max(0, Math.round((chunk.start - start) * ASR_SAMPLE_RATE));
      const chunkEndIndex = Math.min(totalSamples, Math.round((chunk.end - start) * ASR_SAMPLE_RATE));
      for (let index = chunkStartIndex; index < chunkEndIndex; index += 1) {
        const sourceIndex = Math.round((start + index / ASR_SAMPLE_RATE - chunk.start) * ASR_SAMPLE_RATE);
        if (sourceIndex < 0 || sourceIndex >= chunk.data.length) continue;
        output[index] = chunk.data[sourceIndex];
        if (!covered[index]) {
          covered[index] = 1;
          coveredCount += 1;
        }
      }
    }
    if (totalSamples === 0 || coveredCount / totalSamples < 0.82) return null;
    return { duration, sampleRate: ASR_SAMPLE_RATE, samples: output, start };
  }
}
