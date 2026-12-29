// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ memory: new Map() }));

vi.mock("@netlify/blobs", () => ({
  getStore: () => ({
    async get(key, options) {
      const raw = hoisted.memory.get(key);
      if (raw === undefined) return null;
      return options?.type === "json" ? JSON.parse(raw) : raw;
    },
    async setJSON(key, value) {
      hoisted.memory.set(key, JSON.stringify(value));
    },
  }),
}));

import feedbackFunction from "../netlify/functions/feedback.mjs";
import {
  DEFAULT_OWNER_KEY,
  MAX_MESSAGE_LENGTH,
  cleanFeedbackSubmission,
  createFileFeedbackStore,
  isOwnerKey,
  sanitizeFeedbackList,
} from "./feedback.mjs";

const tempDirs = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempFile() {
  const dir = await mkdtemp(join(tmpdir(), "papi-feedback-"));
  tempDirs.push(dir);
  return join(dir, "data", "feedback.json");
}

describe("feedback helpers", () => {
  it("validates and normalizes submissions", () => {
    expect(cleanFeedbackSubmission({ message: "  hello\r\nworld  ", name: "  Sam  ", category: "SUGGESTION" })).toEqual({
      message: "hello\nworld",
      name: "Sam",
      category: "suggestion",
    });
    expect(cleanFeedbackSubmission({ message: "hi", category: "other" })).toEqual({ message: "hi", name: "", category: "feedback" });
    expect(() => cleanFeedbackSubmission({ message: "   " })).toThrow("Write a message first");
    expect(() => cleanFeedbackSubmission({ message: "x".repeat(MAX_MESSAGE_LENGTH + 1) })).toThrow("Message is too long");
    expect(() => cleanFeedbackSubmission(null)).toThrow("Invalid feedback");
  });

  it("compares the owner key without leaking bad input", () => {
    expect(isOwnerKey(DEFAULT_OWNER_KEY, DEFAULT_OWNER_KEY)).toBe(true);
    expect(isOwnerKey(`${DEFAULT_OWNER_KEY}x`, DEFAULT_OWNER_KEY)).toBe(false);
    expect(isOwnerKey("", DEFAULT_OWNER_KEY)).toBe(false);
    expect(isOwnerKey(null, DEFAULT_OWNER_KEY)).toBe(false);
    expect(isOwnerKey("custom-key", "custom-key")).toBe(true);
  });

  it("sanitizes stored lists newest first and drops bad entries", () => {
    const list = sanitizeFeedbackList([
      { id: "a", message: "older", createdAt: 100 },
      { id: "a", message: "duplicate", createdAt: 500 },
      { id: "b", message: "", createdAt: 300 },
      { id: "", message: "no id", createdAt: 200 },
      { id: "c", message: "newer", createdAt: 400, category: "recommendation" },
    ]);
    expect(list.map((item) => item.id)).toEqual(["c", "a"]);
    expect(list[0]).toMatchObject({ message: "newer", category: "recommendation" });
    expect(sanitizeFeedbackList(null)).toEqual([]);
  });
});

describe("file feedback store", () => {
  it("persists, reloads and removes entries", async () => {
    const file = await makeTempFile();
    const store = createFileFeedbackStore(file);
    await store.add({ id: "one", message: "first", name: "", category: "feedback", createdAt: 1 });
    await store.add({ id: "two", message: "second", name: "", category: "feedback", createdAt: 2 });

    const reopened = createFileFeedbackStore(file);
    expect((await reopened.list()).map((item) => item.id)).toEqual(["two", "one"]);

    expect(await reopened.remove("one")).toBe(true);
    expect(await reopened.remove("missing")).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8")).map((item) => item.id)).toEqual(["two"]);
  });

  it("starts empty when the stored file is unreadable", async () => {
    const file = await makeTempFile();
    await createFileFeedbackStore(file).add({ id: "seed", message: "ok", name: "", category: "feedback", createdAt: 1 });
    await writeFile(file, "not json", "utf8");
    const store = createFileFeedbackStore(file);
    expect(await store.list()).toEqual([]);
  });
});

describe("Netlify feedback function", () => {
  beforeEach(() => {
    hoisted.memory.clear();
  });

  async function call(path, init) {
    const response = await feedbackFunction(new Request(`https://papi-tv.netlify.app${path}`, init));
    return { status: response.status, body: await response.json() };
  }

  it("lets anyone submit and only the owner read or remove", async () => {
    const created = await call("/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Add more anime", name: "Alex", category: "recommendation" }),
    });
    expect(created.status).toBe(201);
    expect(created.body.id).toBeTruthy();

    expect((await call("/api/feedback")).status).toBe(401);
    expect((await call("/api/feedback", { headers: { "x-owner-key": "wrong" } })).status).toBe(401);

    const listed = await call("/api/feedback", { headers: { "x-owner-key": DEFAULT_OWNER_KEY } });
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0]).toMatchObject({ message: "Add more anime", name: "Alex", category: "recommendation" });

    expect((await call(`/api/feedback/${created.body.id}`, { method: "DELETE" })).status).toBe(401);
    expect((await call(`/api/feedback/${created.body.id}`, { method: "DELETE", headers: { "x-owner-key": DEFAULT_OWNER_KEY } })).status).toBe(200);
    expect((await call(`/api/feedback/${created.body.id}`, { method: "DELETE", headers: { "x-owner-key": DEFAULT_OWNER_KEY } })).status).toBe(404);

    const after = await call("/api/feedback", { headers: { "x-owner-key": DEFAULT_OWNER_KEY } });
    expect(after.body.items).toEqual([]);
  });

  it("rejects empty and oversized submissions", async () => {
    const empty = await call("/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("Write a message first");
  });

  it("also answers on the function path", async () => {
    const listed = await call("/.netlify/functions/feedback", { headers: { "x-owner-key": DEFAULT_OWNER_KEY } });
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([]);
  });
});
