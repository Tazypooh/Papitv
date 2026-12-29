import { describe, expect, it } from "vitest";

import { ASR_SAMPLE_RATE, LivePcmCapture, encodeWavPcm16, resamplePcm16k } from "@/utils/audioPcm";

describe("audio pcm helpers", () => {
  it("keeps 16k input untouched", () => {
    const input = new Float32Array([0.1, -0.2, 0.3]);
    expect(Array.from(resamplePcm16k(input, ASR_SAMPLE_RATE))).toEqual(Array.from(input));
  });

  it("resamples 48k mono down to 16k by averaging", () => {
    const input = new Float32Array(4800);
    for (let index = 0; index < input.length; index += 1) input[index] = index % 3 === 0 ? 1 : 0;
    const output = resamplePcm16k(input, 48000);
    expect(output.length).toBe(1600);
    expect(output[0]).toBeGreaterThan(0.2);
  });

  it("cuts a timestamped clip out of captured chunks", () => {
    const capture = new LivePcmCapture();
    const chunkLength = ASR_SAMPLE_RATE; // 1 second
    for (let second = 0; second < 10; second += 1) {
      const chunk = new Float32Array(chunkLength);
      chunk.fill(second / 10);
      capture.addChunk(100 + second, chunk);
    }
    const clip = capture.getClip(103, 2);
    expect(clip).not.toBeNull();
    expect(clip!.samples.length).toBe(ASR_SAMPLE_RATE * 2);
    expect(clip!.samples[10]).toBeCloseTo(0.3, 3);
    expect(clip!.samples[ASR_SAMPLE_RATE + 10]).toBeCloseTo(0.4, 3);
  });

  it("rejects a clip that is mostly missing", () => {
    const capture = new LivePcmCapture();
    capture.addChunk(10, new Float32Array(ASR_SAMPLE_RATE));
    expect(capture.getClip(10, 4)).toBeNull();
  });

  it("encodes a 16k mono WAV with a valid header and samples", () => {
    const samples = new Float32Array([0, 0.5, -0.5]);
    const buffer = encodeWavPcm16(samples, ASR_SAMPLE_RATE);
    const view = new DataView(buffer);
    const text = (offset: number, length: number) =>
      String.fromCharCode(...new Uint8Array(buffer, offset, length));
    expect(buffer.byteLength).toBe(44 + samples.length * 2);
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(text(12, 4)).toBe("fmt ");
    expect(text(36, 4)).toBe("data");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(ASR_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBeGreaterThan(16000);
    expect(view.getInt16(48, true)).toBeLessThan(-16000);
  });
});
