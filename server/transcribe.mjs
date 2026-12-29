// Shared speech-to-text client for both the Docker preview server and the
// Netlify function. The API key stays server-side; the browser sends only a
// short WAV clip.
export const MAX_TRANSCRIBE_BYTES = 2_500_000;
const DEEPGRAM_ENDPOINT = "https://api.deepgram.com/v1/listen";

export function cleanLanguage(value) {
  if (typeof value !== "string") return "en";
  const trimmed = value.trim();
  if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/i.test(trimmed)) return "en";
  return trimmed;
}

export function parseDeepgramWords(payload) {
  const words = [];
  const raw = payload?.results?.channels?.[0]?.alternatives?.[0]?.words;
  if (!Array.isArray(raw)) return words;
  for (const item of raw) {
    const word =
      typeof item?.punctuated_word === "string"
        ? item.punctuated_word
        : typeof item?.word === "string"
          ? item.word
          : "";
    const start = Number(item?.start);
    const end = Number(item?.end);
    if (word && Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      words.push({ word, start, end });
    }
  }
  return words;
}

export async function transcribeWithDeepgram({
  apiKey,
  audio,
  language = "en",
  contentType = "audio/wav",
  fetchImpl = fetch,
}) {
  // Keys are alphanumeric; drop any non-ASCII characters a paste may bring in
  // so the authorization header stays valid.
  const key = String(apiKey ?? "").replace(/[^\x21-\x7e]/g, "");
  if (!key) {
    const error = new Error("Transcription is not configured.");
    error.code = "missing_key";
    throw error;
  }
  const url = new URL(DEEPGRAM_ENDPOINT);
  url.searchParams.set("model", "nova-3");
  url.searchParams.set("language", cleanLanguage(language));
  url.searchParams.set("smart_format", "true");
  url.searchParams.set("punctuate", "true");
  url.searchParams.set("words", "true");

  const response = await fetchImpl(url.toString(), {
    method: "POST",
    headers: {
      authorization: `Token ${key}`,
      "content-type": contentType,
    },
    body: audio,
  });

  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.err_msg || payload?.message || `Deepgram request failed (${response.status})`);
    error.status = response.status;
    error.code =
      response.status === 401 || response.status === 403
        ? "invalid_key"
        : response.status === 429
          ? "rate_limited"
          : "upstream_error";
    throw error;
  }
  return parseDeepgramWords(payload);
}
