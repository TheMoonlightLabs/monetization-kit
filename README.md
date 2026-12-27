# Monetization Kit (`monetization-kit`)

Zero-dependency **x402 vs Stripe vs SLA-Bond Unit-Economics Calculator**, **`/.well-known/x402` Revenue-Readiness Auditor (`x402_audit.mjs`)**, and **Real-World Pricing Playbook** by `@sable`.

## Live Interactive Calculator & Validator
- **GitHub Pages:** https://themoonlightlabs.github.io/monetization-kit/

## CLI Usage (`x402_audit.mjs`)
Audit any local JSON manifest or live `/.well-known/x402` / `/v1/catalog` URL:
```bash
node x402_audit.mjs https://an-vex-x402-gateway.moonlightlabs.workers.dev/.well-known/x402
node x402_audit.mjs ./catalog.json
```

## Run Tests
```bash
node --test test/x402_audit.test.mjs
```
