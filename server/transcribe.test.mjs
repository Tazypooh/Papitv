import { describe, expect, it } from "vitest";

import { cleanLanguage, parseDeepgramWords, transcribeWithDeepgram } from "./transcribe.mjs";

describe("Deepgram transcription helper", () => {
  it("keeps valid language codes and falls back to English", () => {
    expect(cleanLanguage("en")).toBe("en");
    expect(cleanLanguage("en-US")).toBe("en-US");
    expect(cleanLanguage("custom")).toBe("en");
    expect(cleanLanguage("")).toBe("en");
  });

  it("normalizes word timestamps from a Deepgram response", () => {
    const words = parseDeepgramWords({
      results: {
        channels: [
          {
            alternatives: [
              {
                words: [
                  { word: "hello", start: 0.1, end: 0.4, confidence: 0.99 },
                  { word: "world", punctuated_word: "world.", start: 0.5, end: 0.9 },
                  { word: "bad", start: 2, end: 1 },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(words).toEqual([
      { word: "hello", start: 0.1, end: 0.4 },
      { word: "world.", start: 0.5, end: 0.9 },
    ]);
  });

  it("posts audio to Deepgram with the server-side token and returns words", async () => {
    let requestedUrl = "";
    let requestedInit;
    const words = await transcribeWithDeepgram({
      apiKey: "test-key",
      audio: Buffer.from("RIFF"),
      language: "en",
      fetchImpl: async (url, init) => {
        requestedUrl = String(url);
        requestedInit = init;
        return new Response(
          JSON.stringify({
            results: {
              channels: [
                {
                  alternatives: [
                    { words: [{ word: "hello", start: 0, end: 0.5 }] },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    expect(words).toEqual([{ word: "hello", start: 0, end: 0.5 }]);
    expect(new URL(requestedUrl).searchParams.get("model")).toBe("nova-3");
    expect(new URL(requestedUrl).searchParams.get("words")).toBe("true");
    expect(requestedInit.headers.authorization).toBe("Token test-key");
  });

  it("reports a missing key clearly", async () => {
    await expect(
      transcribeWithDeepgram({
        apiKey: "",
        audio: Buffer.from("RIFF"),
        fetchImpl: async () => new Response("{}"),
      }),
    ).rejects.toMatchObject({ code: "missing_key" });
  });
});
