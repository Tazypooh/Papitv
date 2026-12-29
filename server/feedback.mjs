import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const DEFAULT_OWNER_KEY = "papi-K7mQ2vX9tR4wZ6nB";
export const MAX_FEEDBACK_ITEMS = 500;
export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_NAME_LENGTH = 60;
export const FEEDBACK_CATEGORIES = ["feedback", "suggestion", "recommendation"];

/** Constant-time check so the owner key cannot be guessed by timing. */
export function isOwnerKey(value, ownerKey = DEFAULT_OWNER_KEY) {
  if (typeof value !== "string" || typeof ownerKey !== "string" || value.length !== ownerKey.length) return false;
  let diff = 0;
  for (let index = 0; index < ownerKey.length; index += 1) diff |= ownerKey.charCodeAt(index) ^ value.charCodeAt(index);
  return diff === 0;
}

export function cleanFeedbackSubmission(input) {
  if (!input || typeof input !== "object") throw new Error("Invalid feedback");
  const message = typeof input.message === "string" ? input.message.replace(/\r\n/g, "\n").trim() : "";
  if (!message) throw new Error("Write a message first");
  if (message.length > MAX_MESSAGE_LENGTH) throw new Error("Message is too long");
  const name = typeof input.name === "string" ? input.name.trim().slice(0, MAX_NAME_LENGTH) : "";
  const rawCategory = typeof input.category === "string" ? input.category.toLowerCase() : "";
  const category = FEEDBACK_CATEGORIES.includes(rawCategory) ? rawCategory : "feedback";
  return { message, name, category };
}

export function sanitizeFeedbackList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const items = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" && entry.id ? entry.id.slice(0, 64) : "";
    if (!id || seen.has(id)) continue;
    let clean;
    try {
      clean = cleanFeedbackSubmission(entry);
    } catch {
      continue;
    }
    seen.add(id);
    items.push({ id, ...clean, createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0 });
  }
  return items.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_FEEDBACK_ITEMS);
}

/** Keeps the inbox in a JSON file, falling back to memory when the disk is read-only. */
export function createFileFeedbackStore(filePath) {
  let items = null;
  let loadPromise = null;
  let chain = Promise.resolve();

  async function load() {
    if (items) return items;
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const raw = await readFile(filePath, "utf8");
          items = sanitizeFeedbackList(JSON.parse(raw));
        } catch {
          items = [];
        }
        return items;
      })();
    }
    return loadPromise;
  }

  async function writeAtomically(nextItems) {
    try {
      await mkdir(dirname(filePath), { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(nextItems), "utf8");
      await rename(temporary, filePath);
    } catch {
      // Keep serving from memory when the disk cannot be written.
    }
  }

  function mutate(mutator) {
    const task = chain.catch(() => undefined).then(async () => {
      const current = await load();
      const { items: nextItems, result } = mutator(current);
      items = nextItems;
      await writeAtomically(nextItems);
      return result;
    });
    chain = task.catch(() => undefined);
    return task;
  }

  return {
    async list() {
      return sanitizeFeedbackList(await load());
    },
    add(entry) {
      return mutate((current) => ({ items: [entry, ...current].slice(0, MAX_FEEDBACK_ITEMS), result: entry }));
    },
    remove(id) {
      return mutate((current) => {
        const nextItems = current.filter((item) => item.id !== id);
        return { items: nextItems, result: nextItems.length !== current.length };
      });
    },
  };
}
