// Feedback inbox for Netlify hosting. The Docker build serves the same API
// from server.mjs; here the entries live in Netlify Blobs so every function
// instance sees the same list.
import { getStore } from "@netlify/blobs";
import { randomBytes } from "node:crypto";

import {
  DEFAULT_OWNER_KEY,
  MAX_FEEDBACK_ITEMS,
  cleanFeedbackSubmission,
  isOwnerKey,
  sanitizeFeedbackList,
} from "../../server/feedback.mjs";

const STORE_NAME = "papi-tv-feedback";
const STORE_KEY = "items";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const store = () => getStore({ name: STORE_NAME, consistency: "strong" });

function ownerKey() {
  return process.env.OWNER_KEY || DEFAULT_OWNER_KEY;
}

function isOwnerRequest(req, url) {
  const header = req.headers.get("x-owner-key");
  const value = header || url.searchParams.get("key") || "";
  return isOwnerKey(value, ownerKey());
}

function feedbackRoute(pathname) {
  for (const prefix of ["/api/feedback", "/.netlify/functions/feedback"]) {
    if (pathname === prefix) return "";
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length + 1);
  }
  return null;
}

async function readItems() {
  const stored = await store().get(STORE_KEY, { type: "json" });
  return sanitizeFeedbackList(stored);
}

export default async (req) => {
  const url = new URL(req.url);
  const route = feedbackRoute(url.pathname);
  if (route === null) return json({ error: "not found" }, 404);

  try {
    if (route === "") {
      if (req.method === "POST") {
        const body = await req.json().catch(() => null);
        const clean = cleanFeedbackSubmission(body);
        const entry = { id: randomBytes(6).toString("hex"), ...clean, createdAt: Date.now() };
        const items = await readItems();
        await store().setJSON(STORE_KEY, [entry, ...items].slice(0, MAX_FEEDBACK_ITEMS));
        return json({ ok: true, id: entry.id }, 201);
      }
      if (req.method === "GET") {
        if (!isOwnerRequest(req, url)) return json({ error: "owner key required" }, 401);
        return json({ items: await readItems() });
      }
      return json({ error: "method not allowed" }, 405);
    }

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(route)) return json({ error: "not found" }, 404);
    if (req.method !== "DELETE") return json({ error: "method not allowed" }, 405);
    if (!isOwnerRequest(req, url)) return json({ error: "owner key required" }, 401);
    const items = await readItems();
    const next = items.filter((item) => item.id !== route);
    if (next.length === items.length) return json({ error: "feedback not found" }, 404);
    await store().setJSON(STORE_KEY, next);
    return json({ ok: true });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "invalid request" }, 400);
  }
};
