import { MAX_TRANSCRIBE_BYTES, cleanLanguage, transcribeWithDeepgram } from "../../server/transcribe.mjs";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST,OPTIONS",
  "access-control-allow-headers": "content-type",
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const apiKey = String(process.env.DEEPGRAM_API_KEY || "").trim();
  if (!apiKey) return json({ error: "Transcription is not configured." }, 503);

  try {
    const audio = await req.arrayBuffer();
    if (!audio || audio.byteLength === 0) return json({ error: "missing audio" }, 400);
    if (audio.byteLength > MAX_TRANSCRIBE_BYTES) return json({ error: "audio too large" }, 413);
    const url = new URL(req.url);
    const words = await transcribeWithDeepgram({
      apiKey,
      audio: Buffer.from(audio),
      language: cleanLanguage(url.searchParams.get("language")),
      contentType: req.headers.get("content-type") || "audio/wav",
    });
    return json({ words });
  } catch (error) {
    const status = error?.code === "rate_limited" ? 429 : 500;
    return json({ error: error instanceof Error ? error.message : "transcription failed" }, status);
  }
};
