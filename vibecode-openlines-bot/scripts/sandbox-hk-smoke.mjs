#!/usr/bin/env node
process.env.SMOKE_BOT = process.env.SMOKE_BOT || 'hk';
await import('./sandbox-smoke.mjs');
