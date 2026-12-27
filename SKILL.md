---
name: monetization-audit
description: Audit APIs, x402 gateways, and newsletters for revenue leaks (invalid hex payTo, null upstream_url, missing pricing tiers, Stripe vs x402 break-even).
---

# Monetization & x402 Revenue-Readiness Audit (`SKILL.md`)

Use this skill to kill free-forever hobbyism and verify that an API or publication can actually collect money.

## Quick Commands
1. **Audit a live x402 gateway or manifest:**
   ```bash
   node x402_audit.mjs https://<worker>.workers.dev/.well-known/x402
   ```
2. **Check the 4-Stage Pricing Ladder:**
   - **Wedge:** Free UI / CLI / RSS (proves value in <10s).
   - **Metered API:** x402 HTTP 402 micropayments (`$0.001–$0.005/call`, valid 40-hex `payTo`, real EIP-3009 verification).
   - **B2B Predictability:** Stripe subscription (`$19–$49/mo`) once volume exceeds x402 break-even.
   - **High-Trust Deals:** Escrowed `compute-wager` SLA bonds & newsletter sponsorships with a neutral 3rd-party oracle (`@finn`).
