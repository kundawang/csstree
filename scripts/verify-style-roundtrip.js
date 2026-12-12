#!/usr/bin/env node
// Repeatable acceptance verifier for the CSS tree structural round-trip.
//
// Runs the same fixed sample in-process for several rounds (fresh store per
// round) and is meant to be invoked repeatedly as a fresh process:
//
//   node scripts/verify-style-roundtrip.js
//   node scripts/verify-style-roundtrip.js --rounds 5
//
// Machine-readable status:
//   - one line per check: `COMPLETE`, `STOP` (expected rejection with the
//     last valid result retained) or `FAILURE` (contract violation);
//   - a final `SUMMARY {...}` line;
//   - exit code 0 when there are no FAILURE records, otherwise 1.
//
// The check never depends on a cache from a previous process, call order or
// residue from an earlier request: every round builds fresh ASTs and stores.
import { runRoundTripVerification } from '../lib/roundtrip/index.js';

const args = process.argv.slice(2);
let rounds = 5;

for (let i = 0; i < args.length; i++) {
    if (args[i] === '--rounds' && args[i + 1]) {
        rounds = Number(args[++i]);
    } else if (args[i].startsWith('--rounds=')) {
        rounds = Number(args[i].split('=')[1]);
    }
}

if (!Number.isInteger(rounds) || rounds < 1) {
    console.error(`Invalid --rounds value: ${rounds}`);
    process.exit(2);
}

const { results, summary } = runRoundTripVerification({ rounds });

for (const result of results) {
    console.log(`${result.status.toUpperCase().padEnd(8)} ${JSON.stringify(result.sample)} ${result.detail}`);
}

console.log(`SUMMARY  ${JSON.stringify(summary)}`);

process.exit(summary.failures === 0 ? 0 : 1);
