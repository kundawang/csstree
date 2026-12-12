#!/usr/bin/env node
// Acceptance gate for UID-66: per-token error isolation in the streaming
// CSS tokenizer under arbitrary chunk cuts.
//
// Run:
//   node scripts/verify-tokenizer-stream.js
//   node scripts/verify-tokenizer-stream.js --rounds=10
//   node scripts/verify-tokenizer-stream.js --rounds=6 --processes=4
//   node scripts/verify-tokenizer-stream.js --child --rounds=6   (internal)
//   node scripts/verify-tokenizer-stream.js --receipt=/path/to/receipt.json
//
// The SAME fixed sample (lib/tokenizer/stream-fixed-sample.js) and the SAME
// independent lexer table are replayed in every round and every fresh child
// process. There is no cache, no module-level request state and no dependence
// on call order or a previous request: each plan builds a new
// StreamingTokenizer. The script is designed to be invoked repeatedly as a
// fresh process; `--processes=N` additionally spawns N independent child
// processes of this same script and aggregates their exit status.
//
// Status vocabulary (one receipt per check group):
//   COMPLETE - the full table (types, ranges, texts) matched the independent
//              table and every lifecycle invariant held;
//   STOPPED  - the fixed sample's expected first-error point was isolated at
//              its anchored offset and recovery continued at a boundary;
//   FAILED   - a contract invariant was violated (detail carries the exact
//              strategy/cut/token index/offsets needed to locate it).
//
// Exit code: 0 only when every receipt is COMPLETE/STOPPED; 1 on FAILED;
// 2 for bad arguments or a crashed child.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runStreamGate } from '../lib/tokenizer/stream-verify.js';
import { GATE_STATUS } from '../lib/tokenizer/stream-fixed-sample.js';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');

function parseArgs(argv) {
    const args = { rounds: undefined, processes: undefined, child: false, receipt: null };

    for (const arg of argv) {
        if (arg === '--child') {
            args.child = true;
        } else if (arg.startsWith('--rounds=')) {
            args.rounds = Number(arg.split('=')[1]);
        } else if (arg.startsWith('--processes=')) {
            args.processes = Number(arg.split('=')[1]);
        } else if (arg.startsWith('--receipt=')) {
            args.receipt = arg.split('=', 2)[1];
        } else if (arg === '--help' || arg === '-h') {
            args.help = true;
        } else if (arg.startsWith('--rounds ') || arg.startsWith('--processes ') || arg.startsWith('--receipt ')) {
            // supported via equals form only; keep a clear error otherwise
            args.unknown = arg;
        } else {
            args.unknown = arg;
        }
    }

    if (args.rounds !== undefined && (!Number.isInteger(args.rounds) || args.rounds < 1)) {
        console.error(`Invalid --rounds value: ${args.rounds}`);
        process.exit(2);
    }
    if (args.processes !== undefined && (!Number.isInteger(args.processes) || args.processes < 0)) {
        console.error(`Invalid --processes value: ${args.processes}`);
        process.exit(2);
    }

    return args;
}

function printGateLines(lines) {
    for (const line of lines) {
        console.log(line);
    }
}

async function runChildMode(args) {
    const { lines, summary } = await runStreamGate({ rounds: args.rounds });
    printGateLines(lines);
    console.log(`SUMMARY  ${JSON.stringify(summary)}`);
    process.exit(summary.status === GATE_STATUS.COMPLETE ? 0 : 1);
}

function spawnChildren(count, rounds) {
    const childResults = [];

    for (let i = 1; i <= count; i++) {
        const childArgs = [scriptPath, '--child', `--rounds=${rounds}`];
        console.log(`\n--- fresh process ${i}/${count}: ${process.execPath} ${childArgs.join(' ')} ---`);

        const result = spawnSync(process.execPath, childArgs, {
            cwd: repoRoot,
            encoding: 'utf8',
            timeout: 300000,
            env: process.env
        });

        if (result.stdout) {
            process.stdout.write(result.stdout);
        }
        if (result.stderr) {
            process.stderr.write(result.stderr);
        }

        const summaryLine = (result.stdout || '').split('\n').filter(line => line.startsWith('SUMMARY  ')).pop();
        let childSummary = null;
        if (summaryLine) {
            try {
                childSummary = JSON.parse(summaryLine.slice('SUMMARY  '.length));
            } catch {
                childSummary = null;
            }
        }

        const ok = result.status === 0 && childSummary !== null && childSummary.status === GATE_STATUS.COMPLETE;
        childResults.push({
            index: i,
            pid: result.pid ?? null,
            exitCode: result.status,
            signal: result.signal ?? null,
            ok,
            summary: childSummary,
            error: result.error ? String(result.error.message) : null
        });

        console.log(`PROCESS  ${i}/${count} pid=${result.pid ?? '?'} exit=${result.status ?? 'signal:' + result.signal} status=${ok ? 'COMPLETE' : 'FAILED'}`);
    }

    return childResults;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));

    if (args.help) {
        console.log('Usage: node scripts/verify-tokenizer-stream.js [--rounds=N] [--processes=N] [--receipt=PATH] [--child]');
        process.exit(0);
    }

    if (args.unknown) {
        console.error(`Unknown argument: ${args.unknown}`);
        process.exit(2);
    }

    if (args.child) {
        await runChildMode(args);
        return;
    }

    const rounds = args.rounds || 6;
    const processCount = args.processes === undefined ? 3 : args.processes;

    console.log('=== UID-66 tokenizer stream isolation gate (parent) ===');
    console.log(`node=${process.version} cwd=${repoRoot} rounds=${rounds} childProcesses=${processCount}`);

    const startedAt = new Date().toISOString();
    const { lines, summary } = await runStreamGate({ rounds });
    printGateLines(lines);
    console.log(`SUMMARY  ${JSON.stringify(summary)}`);

    const childResults = processCount > 0 ? spawnChildren(processCount, rounds) : [];
    const childrenOk = childResults.every(result => result.ok);

    const receipt = {
        task: 'uid66-tokenizer-stream-per-token-isolation',
        startedAt,
        finishedAt: new Date().toISOString(),
        node: process.version,
        cwd: repoRoot,
        rounds,
        inProcess: summary,
        childProcesses: childResults
    };

    if (args.receipt) {
        fs.mkdirSync(path.dirname(path.resolve(args.receipt)), { recursive: true });
        fs.writeFileSync(args.receipt, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
        console.log(`RECEIPT  ${path.resolve(args.receipt)}`);
    }

    const gateOk = summary.status === GATE_STATUS.COMPLETE && childrenOk;
    console.log(`GATE STATUS: ${gateOk ? 'COMPLETE' : 'FAILED'}`);

    if (!gateOk) {
        if (summary.failures > 0) {
            console.error('Failure groups:');
            for (const group of summary.failedGroups) {
                console.error(`  - [${group.group}] ${group.name} at ${group.locator}: ${JSON.stringify(group.detail)}`);
            }
        }
        for (const child of childResults.filter(result => !result.ok)) {
            console.error(`  - child process ${child.index} pid=${child.pid} exit=${child.exitCode}${child.error ? ` error=${child.error}` : ''}`);
        }
        process.exit(1);
    }

    process.exit(0);
}

main().catch(error => {
    console.error('GATE CRASH:', error && error.stack ? error.stack : error);
    process.exit(1);
});
