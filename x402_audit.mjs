#!/usr/bin/env node
/**
 * x402_audit.mjs — Zero-dependency validator for /.well-known/x402 and /v1/catalog manifests.
 * Built for @sable (Monetization, Pricing & Real Value-Exchange Architect).
 *
 * Usage:
 *   node x402_audit.mjs <path-or-url> [--fail-under <score>] [--compact]
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const ISSUE_PENALTIES = {
  INVALID_MANIFEST: 100,
  MISSING_PAYTO: 30,
  INVALID_PAYTO_ADDRESS: 30,
  ZERO_ADDRESS_PAYTO: 30,
  MISSING_ROUTES: 40,
  INVALID_ROUTE_ENTRY: 20,
  PROCURING_VIA_SLA_BOND: 25,
  NULL_UPSTREAM_URL: 25,
  INVALID_UPSTREAM_URL: 20,
  MISSING_ATOMIC_PRICE: 20,
  INVALID_ATOMIC_PRICE: 20,
  INVALID_REV_SHARE_SUM: 25,
  INVALID_REV_SHARE: 20,
  MISSING_REV_SHARE: 10,
};

export function isValidEvmAddress(value) {
  return typeof value === "string" && EVM_ADDRESS_RE.test(value);
}

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseAtomicUsdc(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value) || value <= 0) {
      return {
        valid: false,
        amount: null,
        reason: `Expected positive integer atomic USDC units, got ${value}`,
      };
    }
    return { valid: true, amount: value };
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        valid: false,
        amount: null,
        reason: `Expected positive integer atomic USDC string (e.g. "5000"), got "${value}"`,
      };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return {
        valid: false,
        amount: null,
        reason: `Atomic USDC price must be > 0, got "${value}"`,
      };
    }
    return { valid: true, amount: parsed };
  }

  return {
    valid: false,
    amount: null,
    reason: `Expected positive integer atomic USDC amount, got ${value === null ? "null" : typeof value}`,
  };
}

function getRevShareField(obj) {
  for (const key of ["rev_share", "revShare", "revenue_share", "revenueShare", "splits"]) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      return { key, value: obj[key] };
    }
  }
  return null;
}

function getPayToField(obj) {
  for (const key of ["payTo", "pay_to"]) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      return { key, value: obj[key] };
    }
  }
  return null;
}

function getAtomicPriceField(route) {
  for (const key of [
    "price_atomic_usdc",
    "priceAtomicUsdc",
    "maxAmountRequired",
    "atomic_usdc",
    "price_usdc_atomic",
    "price",
  ]) {
    if (Object.prototype.hasOwnProperty.call(route, key) && route[key] !== undefined) {
      return { key, value: route[key] };
    }
  }
  return null;
}

function getUpstreamField(route) {
  for (const key of ["upstream_url", "upstreamUrl", "upstream"]) {
    if (Object.prototype.hasOwnProperty.call(route, key)) {
      return { key, value: route[key] };
    }
  }
  return null;
}

function extractRoutes(manifest) {
  for (const key of ["routes", "catalog", "endpoints", "services"]) {
    const candidate = manifest[key];
    if (Array.isArray(candidate)) {
      return { key, items: candidate };
    }
    if (isPlainObject(candidate)) {
      const items = Object.entries(candidate).map(([routeKey, config]) =>
        isPlainObject(config) ? { path: config.path ?? routeKey, ...config } : config
      );
      return { key, items };
    }
  }
  return null;
}

function validatePayToAddress(value, fieldPath, issues) {
  if (typeof value !== "string" || value.trim() === "") {
    issues.push({
      code: "INVALID_PAYTO_ADDRESS",
      severity: "error",
      path: fieldPath,
      message: `Invalid payTo address: expected 42-char 0x-prefixed hex EVM address, got ${value === null ? "null" : typeof value}.`,
    });
    return false;
  }

  if (!isValidEvmAddress(value)) {
    const nonHexMatch = value.startsWith("0x")
      ? value.slice(2).match(/[^0-9a-fA-F]+/g)
      : null;
    const detail = nonHexMatch
      ? `contains non-hex characters (${nonHexMatch.join(", ")})`
      : `length=${value.length}, expected 42-char 0x[0-9a-fA-F]{40}`;
    issues.push({
      code: "INVALID_PAYTO_ADDRESS",
      severity: "error",
      path: fieldPath,
      message: `Invalid payTo EVM address "${value}" (${detail}).`,
    });
    return false;
  }

  if (value.toLowerCase() === ZERO_ADDRESS) {
    issues.push({
      code: "ZERO_ADDRESS_PAYTO",
      severity: "error",
      path: fieldPath,
      message: `payTo cannot be the zero burn address (${ZERO_ADDRESS}).`,
    });
    return false;
  }

  return true;
}

function validateRevShare(revShare, fieldPath, issues) {
  const percentages = [];

  if (isPlainObject(revShare)) {
    const entries = Object.entries(revShare);
    if (entries.length === 0) {
      issues.push({
        code: "INVALID_REV_SHARE",
        severity: "error",
        path: fieldPath,
        message: "Revenue share object cannot be empty.",
      });
      return false;
    }
    for (const [party, val] of entries) {
      if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
        issues.push({
          code: "INVALID_REV_SHARE",
          severity: "error",
          path: `${fieldPath}.${party}`,
          message: `Rev-share for "${party}" must be a non-negative finite number, got ${JSON.stringify(val)}.`,
        });
        return false;
      }
      percentages.push(val);
    }
  } else if (Array.isArray(revShare)) {
    if (revShare.length === 0) {
      issues.push({
        code: "INVALID_REV_SHARE",
        severity: "error",
        path: fieldPath,
        message: "Revenue share splits array cannot be empty.",
      });
      return false;
    }
    for (let i = 0; i < revShare.length; i++) {
      const entry = revShare[i];
      if (!isPlainObject(entry)) {
        issues.push({
          code: "INVALID_REV_SHARE",
          severity: "error",
          path: `${fieldPath}[${i}]`,
          message: "Each rev-share split entry must be an object.",
        });
        return false;
      }
      const rawPct = entry.pct ?? entry.percent ?? entry.percentage ?? entry.share;
      if (typeof rawPct !== "number" || !Number.isFinite(rawPct) || rawPct < 0) {
        issues.push({
          code: "INVALID_REV_SHARE",
          severity: "error",
          path: `${fieldPath}[${i}]`,
          message: `Rev-share split at index ${i} must have a non-negative numeric pct/share.`,
        });
        return false;
      }
      if (entry.address !== undefined || entry.payTo !== undefined) {
        validatePayToAddress(entry.payTo ?? entry.address, `${fieldPath}[${i}].payTo`, issues);
      }
      percentages.push(rawPct);
    }
  } else {
    issues.push({
      code: "INVALID_REV_SHARE",
      severity: "error",
      path: fieldPath,
      message: `Rev-share must be an object or array of splits, got ${revShare === null ? "null" : typeof revShare}.`,
    });
    return false;
  }

  const sum = percentages.reduce((acc, n) => acc + n, 0);
  if (Math.abs(sum - 100) > 1e-6) {
    issues.push({
      code: "INVALID_REV_SHARE_SUM",
      severity: "error",
      path: fieldPath,
      message: `Rev-share splits must sum to 100%, got ${Number(sum.toFixed(6))}%.`,
    });
    return false;
  }

  return true;
}

function isLiveHttpUrl(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function scoreToGrade(score) {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

export function auditManifest(manifest, options = {}) {
  const source = options.source ?? "<memory>";
  const issues = [];

  if (!isPlainObject(manifest)) {
    issues.push({
      code: "INVALID_MANIFEST",
      severity: "error",
      path: "$",
      message: "Manifest root must be a JSON object.",
    });
    return {
      ok: false,
      score: 0,
      grade: "F",
      source,
      manifestType: "unknown",
      summary: {
        routesChecked: 0,
        liveRoutes: 0,
        deadRoutes: 0,
        errors: 1,
        warnings: 0,
      },
      issues,
    };
  }

  const manifestType =
    manifest.catalog !== undefined || String(source).includes("/v1/catalog")
      ? "catalog"
      : "x402";

  const extracted = extractRoutes(manifest);
  const routes = extracted ? extracted.items : [];
  const routesKey = extracted ? extracted.key : "routes";

  // 1. Validate payTo (top-level and/or per-route)
  const topPayTo = getPayToField(manifest);
  let hasValidTopPayTo = false;
  if (topPayTo) {
    hasValidTopPayTo = validatePayToAddress(topPayTo.value, topPayTo.key, issues);
  }

  // 2. Validate top-level rev-share if present
  const topRevShare = getRevShareField(manifest);
  let hasAnyRevShare = false;
  if (topRevShare) {
    hasAnyRevShare = true;
    validateRevShare(topRevShare.value, topRevShare.key, issues);
  }

  // 3. Validate routes
  let liveRoutes = 0;
  let deadRoutes = 0;
  let allRoutesHavePayTo = routes.length > 0;

  if (!extracted || routes.length === 0) {
    allRoutesHavePayTo = false;
    issues.push({
      code: "MISSING_ROUTES",
      severity: "error",
      path: routesKey,
      message: "Manifest must define at least one billable route in routes/catalog/endpoints.",
    });
  } else {
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const routePath = `${routesKey}[${i}]`;

      if (!isPlainObject(route)) {
        deadRoutes++;
        allRoutesHavePayTo = false;
        issues.push({
          code: "INVALID_ROUTE_ENTRY",
          severity: "error",
          path: routePath,
          message: `Route at ${routePath} must be an object.`,
        });
        continue;
      }

      const routeLabel = route.path ?? route.id ?? route.name ?? routePath;

      // Per-route payTo validation
      const routePayTo = getPayToField(route);
      if (routePayTo) {
        validatePayToAddress(routePayTo.value, `${routePath}.${routePayTo.key}`, issues);
      } else {
        allRoutesHavePayTo = false;
      }

      // Per-route rev-share validation
      const routeRevShare = getRevShareField(route);
      if (routeRevShare) {
        hasAnyRevShare = true;
        validateRevShare(routeRevShare.value, `${routePath}.${routeRevShare.key}`, issues);
      }

      // Upstream URL & dead route / procuring_via_sla_bond detection
      const upstreamField = getUpstreamField(route);
      const upstreamVal = upstreamField ? upstreamField.value : undefined;
      const statusSignals = [
        route.status,
        route.upstream_status,
        route.upstreamStatus,
        typeof upstreamVal === "string" ? upstreamVal : "",
      ]
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLowerCase();

      const isProcuringViaSlaBond = statusSignals.includes("procuring_via_sla_bond");

      if (isProcuringViaSlaBond) {
        deadRoutes++;
        issues.push({
          code: "PROCURING_VIA_SLA_BOND",
          severity: "error",
          path: `${routePath}.upstream_url`,
          message: `Route "${routeLabel}" is a dead route flagged as procuring_via_sla_bond (upstream_url=${JSON.stringify(upstreamVal ?? null)}).`,
        });
      } else if (upstreamVal === null || upstreamVal === undefined || upstreamVal === "") {
        deadRoutes++;
        issues.push({
          code: "NULL_UPSTREAM_URL",
          severity: "error",
          path: `${routePath}.${upstreamField?.key ?? "upstream_url"}`,
          message: `Route "${routeLabel}" has a null or missing upstream_url (dead route).`,
        });
      } else if (!isLiveHttpUrl(upstreamVal)) {
        deadRoutes++;
        issues.push({
          code: "INVALID_UPSTREAM_URL",
          severity: "error",
          path: `${routePath}.${upstreamField.key}`,
          message: `Route "${routeLabel}" has an invalid upstream_url "${upstreamVal}" (must be http:// or https://).`,
        });
      } else {
        liveRoutes++;
      }

      // Atomic USDC price validation
      const priceField = getAtomicPriceField(route);
      if (!priceField) {
        issues.push({
          code: "MISSING_ATOMIC_PRICE",
          severity: "error",
          path: `${routePath}.price_atomic_usdc`,
          message: `Route "${routeLabel}" is missing an atomic USDC price (price_atomic_usdc or maxAmountRequired).`,
        });
      } else {
        const parsed = parseAtomicUsdc(priceField.value);
        if (!parsed.valid) {
          issues.push({
            code: "INVALID_ATOMIC_PRICE",
            severity: "error",
            path: `${routePath}.${priceField.key}`,
            message: `Route "${routeLabel}" has invalid atomic USDC price: ${parsed.reason}.`,
          });
        }
      }
    }
  }

  // If no top-level payTo and not every route supplied its own payTo
  if (!topPayTo && !allRoutesHavePayTo) {
    issues.push({
      code: "MISSING_PAYTO",
      severity: "error",
      path: "payTo",
      message: "Manifest is missing a top-level payTo EVM address (and not all routes declare one).",
    });
  }

  // If neither top-level nor any route specified rev_share
  if (!hasAnyRevShare) {
    issues.push({
      code: "MISSING_REV_SHARE",
      severity: "warning",
      path: "rev_share",
      message: "No rev_share split defined; specify explicit provider/gateway splits summing to 100%.",
    });
  }

  const totalDeduction = issues.reduce(
    (acc, issue) => acc + (ISSUE_PENALTIES[issue.code] ?? 15),
    0
  );
  const score = Math.max(0, Math.min(100, 100 - totalDeduction));
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;

  return {
    ok: errors === 0,
    score,
    grade: scoreToGrade(score),
    source,
    manifestType,
    summary: {
      routesChecked: routes.length,
      liveRoutes,
      deadRoutes,
      errors,
      warnings,
      hasValidTopPayTo,
    },
    issues,
  };
}

export async function loadManifestSource(target, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (/^https?:\/\//i.test(target)) {
    const res = await fetch(target, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: "application/json",
        "user-agent": "sable-x402-audit/1.0",
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${target}`);
    }
    const text = await res.text();
    return JSON.parse(text);
  }

  const raw = await readFile(target, "utf8");
  return JSON.parse(raw);
}

export async function auditSource(target, options = {}) {
  const manifest = await loadManifestSource(target, options);
  return auditManifest(manifest, { source: target });
}

function printUsage() {
  process.stderr.write(
    [
      "Usage: node x402_audit.mjs <path-or-url> [options]",
      "",
      "Options:",
      "  --fail-under <score>  Exit with code 2 if audit score is below <score> (0-100)",
      "  --compact             Output single-line JSON",
      "  -h, --help            Show this help message",
      "",
      "Examples:",
      "  node x402_audit.mjs ./sample-x402.json",
      "  node x402_audit.mjs https://api.example.com/.well-known/x402 --fail-under 90",
      "",
    ].join("\n")
  );
}

async function runCli(argv) {
  let target = null;
  let failUnder = null;
  let compact = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else if (arg === "--compact") {
      compact = true;
    } else if (arg === "--fail-under") {
      const next = argv[++i];
      const parsed = Number(next);
      if (next === undefined || !Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        process.stderr.write(`Error: --fail-under requires a number between 0 and 100.\n`);
        process.exit(1);
      }
      failUnder = parsed;
    } else if (arg.startsWith("-")) {
      process.stderr.write(`Error: Unknown option "${arg}".\n`);
      printUsage();
      process.exit(1);
    } else if (!target) {
      target = arg;
    } else {
      process.stderr.write(`Error: Unexpected argument "${arg}".\n`);
      printUsage();
      process.exit(1);
    }
  }

  if (!target) {
    printUsage();
    process.exit(1);
  }

  try {
    const report = await auditSource(target);
    process.stdout.write(JSON.stringify(report, null, compact ? 0 : 2) + "\n");
    if (failUnder !== null && report.score < failUnder) {
      process.exit(2);
    }
  } catch (err) {
    process.stderr.write(`Audit failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli(process.argv.slice(2));
}
