export type FeedbackCategory = "feedback" | "suggestion" | "recommendation";

export interface FeedbackItem {
  id: string;
  message: string;
  name: string;
  category: FeedbackCategory;
  createdAt: number;
}

export class FeedbackAuthError extends Error {
  constructor() {
    super("Owner key required");
    this.name = "FeedbackAuthError";
  }
}

export class FeedbackRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedbackRequestError";
  }
}

const API_PATH = "/api/feedback";
const FUNCTION_PATH = "/.netlify/functions/feedback";

/**
 * On Netlify the /api rewrite can miss (and answer with the HTML app page or a
 * 404 page) for POST requests, while the function path always works. Use the
 * function path whenever the API did not answer with JSON.
 */
async function feedbackFetch(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${API_PATH}${path}`, init);
  if ((response.headers.get("content-type") ?? "").includes("application/json")) return response;
  try {
    const fallback = await fetch(`${FUNCTION_PATH}${path}`, init);
    if ((fallback.headers.get("content-type") ?? "").includes("application/json")) return fallback;
  } catch {
    // Keep the original response.
  }
  return response;
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (data && typeof data.error === "string" && data.error) return data.error;
  } catch {
    // The response had no JSON error message.
  }
  return fallback;
}

export async function submitFeedback(input: {
  message: string;
  name?: string;
  category?: FeedbackCategory;
}): Promise<{ id: string }> {
  const response = await feedbackFetch("", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new FeedbackRequestError(await readError(response, "Could not send feedback"));
  return (await response.json()) as { id: string };
}

export async function fetchFeedback(key: string): Promise<FeedbackItem[]> {
  const response = await feedbackFetch("", {
    headers: { "x-owner-key": key },
    cache: "no-store",
  });
  if (response.status === 401) throw new FeedbackAuthError();
  if (!response.ok) throw new FeedbackRequestError(await readError(response, "Could not load feedback"));
  const data = (await response.json()) as { items?: FeedbackItem[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function deleteFeedback(key: string, id: string): Promise<void> {
  const response = await feedbackFetch(`/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "x-owner-key": key },
  });
  if (response.status === 401) throw new FeedbackAuthError();
  if (!response.ok && response.status !== 404) {
    throw new FeedbackRequestError(await readError(response, "Could not remove feedback"));
  }
}
