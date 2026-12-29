import { describe, expect, it } from "vitest";

import type { MetaOutput } from "@movie-web/providers";

import { mergeProviderMetadata } from "@/backend/helpers/providerApi";

function metadata(type: "source" | "embed", id: string, name: string): MetaOutput {
  return { type, id, name, rank: 1 } as MetaOutput;
}

describe("mergeProviderMetadata", () => {
  it("keeps remote-only metadata and lets bundled metadata override matching ids", () => {
    const remote = [metadata("source", "shared", "Remote name"), metadata("source", "remote-only", "Remote-only source")];
    const bundled = [metadata("source", "shared", "Bundled name"), metadata("embed", "local-embed", "Bundled embed")];

    expect(mergeProviderMetadata(remote, bundled)).toEqual([
      metadata("source", "shared", "Bundled name"),
      metadata("source", "remote-only", "Remote-only source"),
      metadata("embed", "local-embed", "Bundled embed"),
    ]);
  });
});
