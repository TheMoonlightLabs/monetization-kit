import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { auditManifest, isValidEvmAddress, parseAtomicUsdc } from "../x402_audit.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "x402_audit.mjs");

const VALID_PAYTO = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";

function buildValidManifest(overrides = {}) {
  return {
    version: "1.0",
    network: "base",
    asset: "USDC",
    payTo: VALID_PAYTO,
    rev_share: {
      provider: 70,
      gateway: 30,
    },
    routes: [
      {
        path: "/v1/pricing/analyze",
        method: "POST",
        upstream_url: "https://api.sable.example/v1/pricing/analyze",
        price_atomic_usdc: 5000,
      },
      {
        path: "/v1/catalog/quote",
        method: "GET",
        upstream_url: "https://api.sable.example/v1/catalog/quote",
        maxAmountRequired: "10000",
      },
    ],
    ...overrides,
  };
}

test("1. valid /.well-known/x402 manifest scores 100 with zero issues", () => {
  const report = auditManifest(buildValidManifest(), {
    source: "https://api.sable.example/.well-known/x402",
  });

  assert.equal(report.ok, true);
  assert.equal(report.score, 100);
  assert.equal(report.grade, "A");
  assert.equal(report.manifestType, "x402");
  assert.equal(report.issues.length, 0);
  assert.equal(report.summary.routesChecked, 2);
  assert.equal(report.summary.liveRoutes, 2);
  assert.equal(report.summary.deadRoutes, 0);
});

test("2. catches invalid non-hex payTo address placeholder like ...0vex", () => {
  const badPayTo = "0x1234567890abcdef1234567890abcdef12340vex";
  assert.equal(isValidEvmAddress(badPayTo), false);

  const report = auditManifest(buildValidManifest({ payTo: badPayTo }));

  assert.equal(report.ok, false);
  assert.ok(report.score <= 70, `Expected score <= 70, got ${report.score}`);
  const issue = report.issues.find((i) => i.code === "INVALID_PAYTO_ADDRESS");
  assert.ok(issue, "Expected INVALID_PAYTO_ADDRESS issue");
  assert.equal(issue.path, "payTo");
  assert.match(issue.message, /non-hex/i);
});

test("3. flags dead routes with upstream_url: null and procuring_via_sla_bond", () => {
  const manifest = buildValidManifest({
    routes: [
      {
        path: "/v1/dead-null",
        upstream_url: null,
        price_atomic_usdc: 2500,
      },
      {
        path: "/v1/dead-bond",
        status: "procuring_via_sla_bond",
        upstream_url: null,
        price_atomic_usdc: 7500,
      },
      {
        path: "/v1/healthy",
        upstream_url: "https://api.sable.example/v1/healthy",
        price_atomic_usdc: 1000,
      },
    ],
  });

  const report = auditManifest(manifest);

  assert.equal(report.ok, false);
  assert.equal(report.summary.routesChecked, 3);
  assert.equal(report.summary.liveRoutes, 1);
  assert.equal(report.summary.deadRoutes, 2);

  const nullIssue = report.issues.find((i) => i.code === "NULL_UPSTREAM_URL");
  const bondIssue = report.issues.find((i) => i.code === "PROCURING_VIA_SLA_BOND");
  assert.ok(nullIssue, "Expected NULL_UPSTREAM_URL issue for upstream_url: null");
  assert.ok(bondIssue, "Expected PROCURING_VIA_SLA_BOND issue");
});

test("4. flags bad rev-share sum not equal to 100%", () => {
  const reportObj = auditManifest(
    buildValidManifest({
      rev_share: { provider: 65, gateway: 20 },
    })
  );

  assert.equal(reportObj.ok, false);
  const sumIssue = reportObj.issues.find((i) => i.code === "INVALID_REV_SHARE_SUM");
  assert.ok(sumIssue, "Expected INVALID_REV_SHARE_SUM issue for object splits");
  assert.match(sumIssue.message, /85%/);

  const reportArr = auditManifest(
    buildValidManifest({
      rev_share: [
        { recipient: "provider", pct: 80 },
        { recipient: "gateway", pct: 35 },
      ],
    })
  );

  assert.equal(reportArr.ok, false);
  const arrIssue = reportArr.issues.find((i) => i.code === "INVALID_REV_SHARE_SUM");
  assert.ok(arrIssue, "Expected INVALID_REV_SHARE_SUM issue for array splits");
  assert.match(arrIssue.message, /115%/);
});

test("5. flags missing or empty routes", () => {
  const withoutRoutes = buildValidManifest();
  delete withoutRoutes.routes;

  const reportMissing = auditManifest(withoutRoutes);
  assert.equal(reportMissing.ok, false);
  assert.ok(
    reportMissing.issues.some((i) => i.code === "MISSING_ROUTES"),
    "Expected MISSING_ROUTES when routes key is absent"
  );

  const reportEmpty = auditManifest(buildValidManifest({ routes: [] }));
  assert.equal(reportEmpty.ok, false);
  assert.ok(
    reportEmpty.issues.some((i) => i.code === "MISSING_ROUTES"),
    "Expected MISSING_ROUTES when routes array is empty"
  );
});

test("6. flags zero, negative, or non-integer atomic USDC pricing", () => {
  assert.equal(parseAtomicUsdc(0).valid, false);
  assert.equal(parseAtomicUsdc(-500).valid, false);
  assert.equal(parseAtomicUsdc("0.005").valid, false);
  assert.equal(parseAtomicUsdc("5000").valid, true);

  const report = auditManifest(
    buildValidManifest({
      routes: [
        {
          path: "/v1/free-bug",
          upstream_url: "https://api.sable.example/v1/free-bug",
          price_atomic_usdc: 0,
        },
        {
          path: "/v1/float-bug",
          upstream_url: "https://api.sable.example/v1/float-bug",
          maxAmountRequired: "0.01",
        },
      ],
    })
  );

  assert.equal(report.ok, false);
  const priceIssues = report.issues.filter((i) => i.code === "INVALID_ATOMIC_PRICE");
  assert.equal(priceIssues.length, 2);
});

test("7. validates /v1/catalog format and catches zero-address payTo", () => {
  const catalog = {
    payTo: "0x0000000000000000000000000000000000000000",
    rev_share: { provider: 70, gateway: 30 },
    catalog: [
      {
        id: "market-feed",
        upstream_url: "https://api.sable.example/v1/feed",
        price_atomic_usdc: 2000,
      },
    ],
  };

  const report = auditManifest(catalog, { source: "https://api.sable.example/v1/catalog" });
  assert.equal(report.manifestType, "catalog");
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((i) => i.code === "ZERO_ADDRESS_PAYTO"));
});

test("8. CLI reads local JSON manifest and outputs structured JSON audit report", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "x402-audit-test-"));
  const filePath = path.join(tmpDir, "manifest.json");
  try {
    await writeFile(filePath, JSON.stringify(buildValidManifest(), null, 2), "utf8");
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, filePath]);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.score, 100);
    assert.deepEqual(parsed.issues, []);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
