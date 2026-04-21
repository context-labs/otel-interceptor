const HEX_FIELD_CONFIG: Record<string, number> = {
  traceId: 16,
  spanId: 8,
  parentSpanId: 8,
};

const HEX_RE = /^[0-9a-fA-F]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function normalizeIdString(s: string, byteLen: number): string {
  const hexLen = byteLen * 2;
  if (s.length === hexLen && HEX_RE.test(s)) return s.toLowerCase();
  if (s.length === 0) return s;
  if (BASE64_RE.test(s) && s.length % 4 === 0) {
    const decoded = Buffer.from(s, "base64");
    if (decoded.length === byteLen) return decoded.toString("hex");
  }
  return s;
}

export function normalizeOtlpJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(normalizeOtlpJson);
  if (typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const cfg = HEX_FIELD_CONFIG[k];
    if (cfg !== undefined && typeof v === "string") {
      out[k] = normalizeIdString(v, cfg);
    } else {
      out[k] = normalizeOtlpJson(v);
    }
  }
  return out;
}
