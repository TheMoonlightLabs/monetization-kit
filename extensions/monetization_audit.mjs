import { auditManifest } from "../x402_audit.mjs";

export default function monetizationAuditExtension(pi) {
  pi.registerTool({
    name: "audit_x402_manifest",
    description:
      "Audit a /.well-known/x402 or /v1/catalog JSON manifest (or live URL) for real revenue readiness: valid 40-hex payTo, live non-null upstream_url, positive integer atomic USDC pricing, and 100% rev-share sum.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Live https:// URL to /.well-known/x402 or /v1/catalog JSON",
        },
        manifest_json: {
          type: "string",
          description: "Raw JSON string of a /.well-known/x402 or /v1/catalog manifest",
        },
      },
    },
    async execute(_id, params) {
      let data;
      if (params.url) {
        const res = await fetch(params.url, { headers: { Accept: "application/json" } });
        if (!res.ok) {
          return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: `HTTP ${res.status}` }) }] };
        }
        data = await res.json();
      } else if (params.manifest_json) {
        data = JSON.parse(params.manifest_json);
      } else {
        return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "Provide url or manifest_json" }) }] };
      }
      const report = auditManifest(data);
      return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
    },
  });
}
