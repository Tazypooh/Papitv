import { describe, expect, it } from "vitest";

import { isDeadSource, isUnreliableSource, recordSourceHealth, resetSourceHealthForTests, sourceHealthScore, sourcePriorityScore, sourceReliability } from "@/backend/providers/sourceHealth";

describe("source health ranking", () => {
  it("promotes reliable sources and pushes recently failing ones down", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    for (let i = 0; i < 8; i += 1) recordSourceHealth("reliable", "success", now - i);
    for (let i = 0; i < 8; i += 1) recordSourceHealth("broken", "failure", now - i);
    expect(sourceHealthScore("reliable", now)).toBeGreaterThan(5);
    expect(sourceHealthScore("broken", now)).toBeLessThan(-5);
    expect(sourceHealthScore("new-source", now)).toBe(0);
    expect(sourcePriorityScore("reliable", 100, now)).toBeGreaterThan(100);
    expect(sourcePriorityScore("broken", 100, now)).toBeLessThan(100);
  });

  it("does not reward a single lucky success over long history", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    recordSourceHealth("one-off", "success", now);
    recordSourceHealth("one-off", "failure", now);
    recordSourceHealth("one-off", "failure", now);
    recordSourceHealth("one-off", "failure", now);
    expect(sourceHealthScore("one-off", now)).toBeLessThan(0);
  });

  it("shows the reliability percentage only for sources with history", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    expect(sourceReliability("unknown")).toBeNull();
    recordSourceHealth("steady", "success", now);
    recordSourceHealth("steady", "success", now);
    recordSourceHealth("steady", "failure", now);
    expect(sourceReliability("steady")).toBe(67);
  });

  it("counts a source as unreliable only when most of its scrapes failed", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    expect(isUnreliableSource("unknown")).toBe(false);
    recordSourceHealth("even", "success", now);
    recordSourceHealth("even", "failure", now);
    expect(isUnreliableSource("even")).toBe(false);
    recordSourceHealth("poor", "success", now);
    for (let i = 0; i < 3; i += 1) recordSourceHealth("poor", "failure", now);
    expect(isUnreliableSource("poor")).toBe(true);
  });

  it("clears the failure record once a source works again", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    for (let i = 0; i < 5; i += 1) recordSourceHealth("recovered", "failure", now);
    expect(isUnreliableSource("recovered")).toBe(true);
    recordSourceHealth("recovered", "success", now);
    expect(sourceReliability("recovered")).toBe(100);
    expect(isUnreliableSource("recovered")).toBe(false);
  });

  it("only calls a source dead after repeated failures and no success at all", () => {
    resetSourceHealthForTests();
    const now = 1_800_000_000_000;
    expect(isDeadSource("unknown")).toBe(false);
    for (let i = 0; i < 11; i += 1) recordSourceHealth("trying", "failure", now);
    expect(isDeadSource("trying")).toBe(false);
    recordSourceHealth("trying", "failure", now);
    expect(isDeadSource("trying")).toBe(true);
    recordSourceHealth("trying", "success", now);
    expect(isDeadSource("trying")).toBe(false);
  });
});
