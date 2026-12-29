// Netlify Edge Function (Deno) with the same behaviour as the Node proxy.
// Edge requests leave from the edge node closest to the viewer, while the Node
// function runs from one region that several upstreams answer with a Cloudflare
// challenge. Edge functions run before redirects, so every proxy path the app
// uses is served from here; the Node function remains as the fallback when the
// edge function cannot answer.
export { default } from "../functions/proxy.mjs";

export const config = { path: ["/edge-proxy", "/proxy", "/stream.m3u8", "/stream.mp4"] };
