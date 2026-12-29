import { describe, expect, it } from "vitest";

import { getAudioTrackDisplayName, isEnglishAudioTrack, isEnglishLanguage, pickEnglishLanguageMatch } from "@/utils/language";

describe("isEnglishLanguage", () => {
  it.each(["en", "en-US", "eng", "eng-GB", "English", "English (US)"])("accepts known English language labels (%s)", (language) => {
    expect(isEnglishLanguage(language)).toBe(true);
  });

  it.each([null, undefined, "", "unknown", "ja", "fr-FR", "envelope", "england"])("rejects unknown or non-English labels (%s)", (language) => {
    expect(isEnglishLanguage(language)).toBe(false);
  });
});

describe("isEnglishAudioTrack", () => {
  it("uses the track label only when the declared language is absent", () => {
    expect(isEnglishAudioTrack("ja", "English")).toBe(false);
    expect(isEnglishAudioTrack("", "English")).toBe(true);
    expect(isEnglishAudioTrack(null, "English")).toBe(true);
  });
});

describe("getAudioTrackDisplayName", () => {
  it("names known tracks instead of showing unknown", () => {
    expect(getAudioTrackDisplayName({ language: "en", label: "" }, "Unknown")).toBe("English");
    expect(getAudioTrackDisplayName({ language: "ja", label: "" }, "Unknown")).not.toBe("Unknown");
    expect(getAudioTrackDisplayName({ language: "unknown", label: "Hindi" }, "Unknown")).toBe("Hindi");
    expect(getAudioTrackDisplayName({ language: "unknown", label: "" }, "Unknown")).toBe("Unknown");
  });
});

describe("pickEnglishLanguageMatch", () => {
  const captions = [
    { id: "a", language: "French" },
    { id: "b", language: "English" },
    { id: "c", language: "en-US" },
    { id: "d", language: "en" },
    { id: "e", language: "en-GB" },
  ];

  it("prefers an exact language tag", () => {
    expect(pickEnglishLanguageMatch(captions, "en")?.id).toBe("d");
    expect(pickEnglishLanguageMatch(captions, "en-GB")?.id).toBe("e");
  });

  it("falls back to regional variants and other English labels", () => {
    expect(pickEnglishLanguageMatch([{ id: "c", language: "en-US" }, { id: "b", language: "English" }], "en")?.id).toBe("c");
    expect(pickEnglishLanguageMatch([{ id: "b", language: "English" }], "en")?.id).toBe("b");
    expect(pickEnglishLanguageMatch([{ id: "x", language: "eng" }], "en")?.id).toBe("x");
  });

  it("returns nothing when no English caption exists", () => {
    expect(pickEnglishLanguageMatch([{ id: "x", language: "ja" }], "en")).toBeUndefined();
    expect(pickEnglishLanguageMatch(captions, "ja")).toBeUndefined();
  });
});
