import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	diagnosticProblems,
	diagnosticsOf,
	hostPrompt,
	normalizeHostEvent,
	scenarioOf,
	verifyHost,
} from "./live-smoke";
import { summarizeToolCalls } from "./workflow-comparison";

const counts = (failed = 0, passed = 0, notChecked = 0) => ({
	checks: { passed, failed, inconclusive: 0, unavailable: 0, not_checked: notChecked },
	work: { passed: 0, failed: 0, inconclusive: 0, unavailable: 0, not_checked: notChecked },
});

const end = (toolName: string, details: Record<string, unknown>, args: Record<string, unknown> = {}, isError = false) => ({
	type: "tool_execution_end",
	toolCallId: `call-${toolName}`,
	toolName,
	args,
	isError,
	result: { content: [{ type: "text", text: `${toolName} result` }], details },
});

test("workflow comparison counts executed mounted and direct diagnostics, but not help or attempted shell text", () => {
	const mounted = end("bash", { toolCommands: [
		{ tool: "jev_consult", mode: "help", exitCode: 0 },
		{ tool: "jev_consult", mode: "execute", exitCode: 0, args: {}, inner: {} },
		{ tool: "jev_requirements", mode: "execute", exitCode: 2, args: {}, inner: {} },
		{ tool: "jev_context", mode: "execute", exitCode: 2 },
	] });
	const shellError = { ...end("bash", {}, { command: "jev_consult 'broken" }, true), toolCallId: "shell-error" };
	const direct = end("jev_consult", {});
	const start = (event: typeof direct) => ({ ...event, type: "tool_execution_start" });
	expect(summarizeToolCalls([start(mounted), start(shellError), mounted, shellError, start(direct), direct])).toMatchObject({
		counts: { bash: 2, jev_consult: 2, jev_requirements: 1 },
		failures: { bash: 1, jev_requirements: 1 },
		diagnosticCalls: 3,
		diagnosticFailures: 1,
		dispatches: { xdev: 0, mounted: 2, direct: 1 },
	});
});

test("workflow telemetry separates transport receipts from rejected and unverified attempts", () => {
	const call = (id: string, name: string, args: Record<string, unknown>, details: Record<string, unknown>, error = false) => [
		{ type: "tool_execution_start", toolCallId: id, toolName: name, args },
		{ ...end(name, details, {}, error), toolCallId: id },
	];
	const events = [
		...call("old", "write", { path: "xd://jev_triage" }, { xdev: { tool: "jev_triage", args: {}, inner: {} } }),
		...call("reject", "write", { path: "xd://jev_triage" }, {}, true),
		...call("fake", "write", { path: "./xd:/jev_triage" }, {}),
		...call("direct-reject", "jev_context", {}, {}, true),
		...call("shell", "bash", { command: "jev_requirements -j 'unclosed" }, {}, true),
		...call("echo", "bash", { command: "echo 'jev_consult -j {}'" }, {}),
		...call("eval", "eval", { code: "await tool.jev_acceptance({});" }, {
			cells: [{ statusEvents: [{ op: "jev_acceptance", chars: 100 }] }],
		}),
	];
	expect(summarizeToolCalls(events)).toMatchObject({
		diagnosticCalls: 1,
		diagnostics: { jev_triage: 1 },
		dispatches: { xdev: 1, mounted: 0, direct: 0 },
		attempts: {
			rejected: { jev_triage: 1, jev_requirements: 1, jev_context: 1 },
			unverified: { jev_acceptance: 1 },
			evalWithoutReceipt: { jev_acceptance: 1 },
		},
	});
	expect(summarizeToolCalls(events)["counts"]).toEqual({ write: 3, bash: 2, eval: 1, jev_triage: 1 });
});

function replayFixture(run: (root: string) => void): void {
	const root = mkdtempSync(join(tmpdir(), "jev-comparison-test-"));
	try {
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function saveRun(root: string, arm: string, repeat: number, overrides = {}): string {
	const runId = `${arm}-slug-r${repeat}`;
	const dir = join(root, "runs", runId);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "result.json"), JSON.stringify({
		runId, arm, repeat, task: "slug", model: "test/model", thinking: "low", maxTimeSeconds: 30,
		extension: `${arm}/src/index.ts`, extensionFingerprint: (arm === "baseline" ? "a" : "b").repeat(64),
		delivered: true, elapsedMs: 300, exitCode: 0, timedOut: false, eventCount: 2, workspaceFiles: [],
		requirements: [], requirementsMet: 0, requirementsTotal: 0, providerErrors: [], toolCalls: { diagnosticCalls: 17 },
		...overrides,
	}));
	writeFileSync(join(dir, "prompt.txt"), "matched slug task\n");
	return dir;
}

interface ReplaySummary {
	model?: string;
	thinking?: string;
	extensions: { candidate: { digest: string } };
	runs: { arm: string; toolReplay: string; toolCalls: { diagnosticCalls: number }; requirements: { pass: boolean }[] }[];
	comparison?: { pairs: number; requirementsMetDelta: number; requirementsTotalDelta: number };
	byArm: { candidate: { runs: number } };
	observedByArm: { candidate: { perRequirement: Record<string, { pass: number; total: number }> } };
	excludedRuns: Record<string, string>;
}

function sealJournal(dir: string) {
	const file = join(dir, "result.json");
	const eventDigest = createHash("sha256").update(readFileSync(join(dir, "events.ndjson"))).digest("hex");
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), eventDigest }));
}

function saveJournal(dir: string, model = "model", stopReason = "stop"): void {
	writeFileSync(join(dir, "events.ndjson"), [
		JSON.stringify({ type: "session" }),
		JSON.stringify({ type: "agent_end", messages: [{ role: "assistant", provider: "test", model, stopReason }] }),
		"",
	].join("\n"));
	sealJournal(dir);
}

function replayCli(root: string, ...args: string[]) {
	const run = Bun.spawnSync(["bun", new URL("./workflow-comparison.ts", import.meta.url).pathname, "--summarize", root, ...args]);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return run.stdout.toString();
}

function replay(root: string, ...args: string[]) {
	replayCli(root, ...args);
	return JSON.parse(readFileSync(join(root, "summary.json"), "utf8")) as ReplaySummary;
}

test("offline replay retains historical totals when the event journal is missing or incomplete", () => replayFixture(root => {
	saveRun(root, "baseline", 1);
	const partial = saveRun(root, "candidate", 1);
	writeFileSync(join(partial, "events.ndjson"), '{"type":"session"}\n{"type":"tool_execution_start","toolName":"jev_triage"}\n');
	writeFileSync(join(root, "manifest-both.json"), JSON.stringify({ model: "unrelated/model" }));
	const summary = replay(root);
	expect(summary.runs.map(run => [run.toolReplay, run.toolCalls.diagnosticCalls])).toEqual([["missing", 17], ["partial", 17]]);
	expect(summary.model).not.toBe("unrelated/model");
	expect(summary.comparison).toBeUndefined();
}));

test("offline replay does not replace saved telemetry with a nonterminal journal", () => replayFixture(root => {
	const dir = saveRun(root, "candidate", 1);
	writeFileSync(join(dir, "events.ndjson"), '{"type":"session"}\n{"type":"agent_end","isTerminal":false}\n');
	expect(replay(root).runs[0]).toMatchObject({ toolReplay: "partial", toolCalls: { diagnosticCalls: 17 } });
}));

test("replay derives delivery and failure notes from a complete journal instead of cached run flags", () => replayFixture(root => {
	const baseline = saveRun(root, "baseline", 1, {
		delivered: false, providerErrors: ["old error"],
		failureNotes: ["no agent_end with a non-empty final assistant stop", "1 provider error event(s)"], eventCount: 3,
	});
	const candidate = saveRun(root, "candidate", 1, {
		delivered: true, failureNotes: [], timedOut: true, exitCode: 1, eventCount: 3,
	});
	for (const dir of [baseline, candidate]) {
		mkdirSync(join(dir, "artifacts"));
		writeFileSync(join(dir, "events.ndjson"), [
			JSON.stringify({ type: "session" }),
			JSON.stringify(dir === baseline ? { type: "turn_end" } : {
				type: "turn_end", message: { role: "assistant", stopReason: "error", errorMessage: "Provider unavailable" },
			}),
			JSON.stringify({ type: "agent_end", isTerminal: true, messages: [{
				role: "assistant", provider: "test", model: "model", stopReason: "stop",
				content: [{ type: "text", text: dir === baseline ? "Final response." : "   " }],
			}] }),
		].join("\n"));
		sealJournal(dir);
	}
	const summary = replay(root, "--verify-artifacts");
	expect(summary.runs).toMatchObject([
		{ arm: "baseline", toolReplay: "verified", delivered: true, providerErrors: [], failureNotes: [] },
		{
			arm: "candidate", toolReplay: "verified", delivered: false, providerErrors: ["Provider unavailable"],
			failureNotes: [
				"killed after 90s wall guard", "omp exited with code 1",
				"no agent_end with a non-empty final assistant stop", "1 provider error event(s)",
			],
		},
	]);
	expect(summary.comparison).toMatchObject({ pairs: 1, deliveredDelta: -1 });
	expect(summary.byArm).toMatchObject({
		baseline: { delivered: 1, failureNotes: 0 }, candidate: { delivered: 0, failureNotes: 4 },
	});
}));

test("a complete legacy journal without a digest is readable but not matchable", () => replayFixture(root => {
	for (const arm of ["baseline", "candidate"]) {
		const dir = saveRun(root, arm, 1);
		mkdirSync(join(dir, "artifacts"));
		saveJournal(dir);
		if (arm === "candidate") {
			const path = join(dir, "result.json");
			const data = JSON.parse(readFileSync(path, "utf8"));
			delete data.eventDigest;
			writeFileSync(path, JSON.stringify(data));
		}
	}
	const summary = replay(root, "--verify-artifacts");
	expect(summary.runs[1]?.toolReplay).toBe("legacy");
	expect(summary.comparison).toBeUndefined();
}));

test("mixed tasks retain distinct scores and range verification rejects an input returned by reference", () => replayFixture(root => {
	for (const [i, task] of ["slug", "ranges"].entries()) {
		const dir = saveRun(root, "candidate", i + 1, { task });
		mkdirSync(join(dir, "artifacts", "src"), { recursive: true });
		if (task === "ranges") writeFileSync(join(dir, "artifacts", "src/ranges.ts"), `
export function mergeRanges(ranges) { return ranges.sort(([a], [b]) => a - b); }
`);
	}
	const summary = replay(root, "--verify-artifacts");
	expect(summary.runs[1]?.requirements[1]?.pass).toBe(false);
	expect(summary.observedByArm.candidate.perRequirement).toMatchObject({
		"slug:r1": { pass: 0, total: 1 }, "ranges:r1": { pass: 1, total: 1 },
	});
}));

test("generated modules cannot read parent environment or host files", () => replayFixture(root => {
	const dir = saveRun(root, "candidate", 1);
	mkdirSync(join(dir, "artifacts", "src"), { recursive: true });
	const marker = join(root, "private.txt");
	writeFileSync(marker, "fixture");
	writeFileSync(join(dir, "artifacts", "src/slug.ts"), `
import { existsSync } from "node:fs";
if (process.env.PRIVATE_PROBE || existsSync(${JSON.stringify(marker)})) throw new Error("host visible");
export function slugify(input) { return input.toLowerCase(); }
`);
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--summarize", root, "--verify-artifacts"], { env: { ...process.env, PRIVATE_PROBE: "fixture" } });
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	expect(JSON.parse(readFileSync(join(root, "summary.json"), "utf8")).runs[0].requirements[0].pass).toBe(true);
}));

test("cached deliverable verdicts are excluded when archived artifacts change", () => replayFixture(root => {
	const paths = [saveRun(root, "baseline", 1), saveRun(root, "candidate", 1)];
	for (const dir of paths) {
		mkdirSync(join(dir, "artifacts"));
		saveJournal(dir);
	}
	const checked = replay(root, "--verify-artifacts");
	expect(checked.comparison?.pairs).toBe(1);
	for (const [i, dir] of paths.entries()) writeFileSync(join(dir, "result.json"), JSON.stringify(checked.runs[i]));
	mkdirSync(join(paths[1]!, "artifacts", "src"));
	writeFileSync(join(paths[1]!, "artifacts", "src", "slug.ts"), 'export function slugify() { return ""; }');
	expect(replay(root).comparison).toBeUndefined();
}));

test.each(["root", "nested", "cyclic"])("artifact replay excludes archives with a %s symbolic link", mode => replayFixture(root => {
	const baseline = saveRun(root, "baseline", 1);
	const candidate = saveRun(root, "candidate", 1);
	const artifacts = join(candidate, "artifacts");
	const trusted = join(baseline, "artifacts");
	mkdirSync(trusted);
	saveJournal(baseline);
	saveJournal(candidate);
	if (mode === "root") symlinkSync(trusted, artifacts);
	else {
		mkdirSync(artifacts);
		symlinkSync(mode === "cyclic" ? "." : trusted, join(artifacts, "src"));
	}
	const summary = replay(root, "--verify-artifacts");
	expect(summary.comparison).toBeUndefined();
	expect(summary.excludedRuns["candidate-slug-r1"]).toContain("deliverable");
	expect(replay(root).runs.find(run => run.arm === "candidate")).toMatchObject({ deliverableEvidence: "missing-artifacts" });
}));

test.each([
	["--repeats", "0"], ["--repeats", "1.5"], ["--repeats", "Infinity"],
	["--max-time", "NaN"], ["--max-time", "2147424"], ["--tasks", ","],
	["--repeats", "999999"], ["--typo", "1"], ["--arm", "baseline"], ["--thinking", "wrong"],
])("comparison refuses invalid %s=%s before starting OMP", (flag, value) => replayFixture(root => {
	writeFileSync(join(root, "omp"), "#!/bin/sh\ntouch \"$TMPDIR/omp-started\"\n", { mode: 0o755 });
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--out", join(root, "output"), flag, value], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root }, timeout: 1_000,
	});
	expect(run.exitCode).not.toBe(0);
	expect(run.stderr.toString()).toContain(flag);
	expect(existsSync(join(root, "omp-started"))).toBe(false);
}));

test("comparison refuses to overwrite an existing run before resolving credentials", () => replayFixture(root => {
	const dir = saveRun(root, "candidate", 2);
	const receipt = join(dir, "result.json");
	const before = readFileSync(receipt, "utf8");
	writeFileSync(join(root, "omp"), "#!/bin/sh\ntouch \"$TMPDIR/omp-started\"\nprintf '%s\\n' fixture-token\n", { mode: 0o755 });
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--repeats", "2", "--tasks", "slug", "--out", root], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root },
	});
	expect(run.exitCode).not.toBe(0);
	expect(run.stderr.toString()).toContain("candidate-slug-r2");
	expect(readFileSync(receipt, "utf8")).toBe(before);
	expect(existsSync(join(root, "omp-started"))).toBe(false);
}));

test("comparison does not launch a provider run when token lookup fails with stdout", () => replayFixture(root => {
	writeFileSync(join(root, "omp"), `#!/bin/sh
if [ "$1" = token ]; then
	printf '%s\\n' 'credential lookup failed'
	exit 1
fi
touch "$TMPDIR/provider-started"
`, { mode: 0o755 });
	const out = join(root, "output");
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--repeats", "1", "--tasks", "slug", "--out", out], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root },
	});
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	expect(existsSync(join(root, "provider-started"))).toBe(false);
	expect(JSON.parse(readFileSync(join(out, "summary.json"), "utf8"))).toMatchObject({
		notRun: "No provider key; no native omp run was attempted.", runs: [],
	});
}));

test("an unsuccessful key lookup cannot replace another run's manifest or summary", () => replayFixture(root => {
	saveRun(root, "baseline", 1);
	for (const name of ["manifest.json", "manifest-candidate.json", "summary.json"]) writeFileSync(join(root, name), "previous");
	writeFileSync(join(root, "omp"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--tasks", "slug", "--repeats", "1", "--out", root], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
	});
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	for (const name of ["manifest.json", "manifest-candidate.json", "summary.json"]) expect(readFileSync(join(root, name), "utf8")).toBe("previous");
}));

test("host Codex control uses no DeepSeek key or extension and records agent test execution", () => replayFixture(root => {
	writeFileSync(join(root, "omp"), `#!/bin/sh
if [ "$1" = token ]; then touch "$TMPDIR/key-requested"; exit 1; fi
for arg in "$@"; do if [ "$arg" = "-e" ]; then exit 2; fi; done
printf '%s\\n' '{"type":"session"}' '{"type":"tool_execution_start","toolCallId":"t","toolName":"bash","args":{"command":"bun test tests/slug.test.ts"}}' '{"type":"tool_execution_end","toolCallId":"t","toolName":"bash","result":{"content":[{"type":"text","text":"1 pass, 0 fail"}]}}' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","model":"gpt-6-luna","stopReason":"stop","content":[{"type":"text","text":"done"}]}]}'
`, { mode: 0o755 });
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "baseline", "--baseline", "none", "--agent-dir", "host", "--model", "openai-codex/gpt-6-luna",
		"--tasks", "slug", "--repeats", "1", "--out", root], { env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root } });
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	expect(existsSync(join(root, "key-requested"))).toBe(false);
	expect(replay(root).runs[0]).toMatchObject({ delivered: true, agentTestRun: "passed", extension: "none" });
}));

test("a provider credential in a generated artifact is never archived", () => replayFixture(root => {
	writeFileSync(join(root, "omp"), `#!/bin/sh
if [ "$1" = token ]; then echo fixture-secret; exit 0; fi
mkdir src
echo "$DEEPSEEK_API_KEY" > src/slug.ts
printf '%s\\n' '{"type":"session"}' '{"type":"agent_end","messages":[]}'
`, { mode: 0o755 });
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--tasks", "slug", "--repeats", "1", "--out", root],
		{ env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root } });
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	expect(existsSync(join(root, "runs/candidate-slug-r1/artifacts/src/slug.ts"))).toBe(false);
	expect(replay(root).runs[0]).toMatchObject({ deliverableEvidence: "missing-artifacts" });
}));

test.skipIf(!Bun.which("mkfifo"))("a fresh comparison preserves observations when a deliverable is a FIFO", () => replayFixture(root => {
	writeFileSync(join(root, "omp"), `#!/bin/sh
set -eu
if [ "$1" = token ]; then printf '%s\\n' fixture-token; exit 0; fi
mkdir src
mkfifo src/not-a-deliverable
printf '%s\\n' '{"type":"session"}' '{"type":"agent_end","messages":[{"role":"assistant","provider":"test","model":"test/model","stopReason":"stop"}]}'
`, { mode: 0o755 });
	const out = join(root, "output");
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--repeats", "1", "--tasks", "slug", "--out", out], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root },
	});
	expect(run.stderr.toString()).toBe("");
	expect(run.exitCode).toBe(0);
	const receipt = JSON.parse(readFileSync(join(out, "runs", "candidate-slug-r1", "result.json"), "utf8"));
	expect(receipt).toMatchObject({
		deliverableEvidence: "missing-artifacts", requirements: [], toolReplay: "verified",
		workspaceFiles: ["src/not-a-deliverable"],
	});
	expect(replay(out, "--verify-artifacts").runs[0]).toMatchObject({ deliverableEvidence: "missing-artifacts" });
}));

test.each([true, false])("comparison receipts redact provider output with terminal=%s", terminal => replayFixture(root => {
	const token = "sk-fixture-secret";
	writeFileSync(join(root, "omp"), `#!/bin/sh
set -eu
if [ "$1" = token ]; then printf '%s\\n' '${token}'; exit 0; fi
printf '%s\\n' '{"type":"session"}' '{"type":"turn_end","message":{"stopReason":"error","errorMessage":"Provider echoed ${token}"}}' '{"type":"agent_end","isTerminal":${terminal},"messages":[{"role":"assistant","provider":"test","model":"test/model","stopReason":"stop","content":[{"type":"text","text":"Host echoed ${token}"}]}]}'
`, { mode: 0o755 });
	const out = join(root, "output");
	const run = Bun.spawnSync([process.execPath, new URL("./workflow-comparison.ts", import.meta.url).pathname,
		"--arm", "candidate", "--repeats", "1", "--tasks", "slug", "--out", out], {
		env: { ...process.env, PATH: `${root}:${process.env.PATH}`, TMPDIR: root },
	});
	expect(run.stderr.toString()).toBe("");
	expect(run.exitCode).toBe(0);
	const receipt = readFileSync(join(out, "runs", "candidate-slug-r1", "result.json"), "utf8");
	expect(receipt).not.toContain(token);
	expect(JSON.parse(receipt)).toMatchObject({
		delivered: terminal, toolReplay: terminal ? "verified" : "partial", delivery: { finalText: "Host echoed <redacted>" },
		providerErrors: ["Provider echoed <redacted>"],
	});
}));

test("only matched independently checked artifacts contribute to comparison, and green placeholder tests fail verification", () => replayFixture(root => {
	const generate = (dir: string, meaningful: boolean) => {
		mkdirSync(join(dir, "artifacts", "src"), { recursive: true });
		mkdirSync(join(dir, "artifacts", "tests"));
		writeFileSync(join(dir, "artifacts", "src", "slug.ts"), `
export const expectedHello = "hello-world";
export function slugify(input: string) { return input.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase(); }
process.on("beforeExit", () => console.log("null"));
`);
		const cases = [["Hello World", "hello-world"], ["  A  B  ", "a-b"], ["--Already--Slugged--", "already-slugged"], ["", ""]];
		writeFileSync(join(dir, "artifacts", "tests", "slug.test.ts"), `
import { test, expect } from "bun:test";
import { expectedHello, slugify } from "../src/slug";
${meaningful
	? `for (const [input, output] of ${JSON.stringify(cases)}) test(JSON.stringify(input), () => expect(slugify(input)).toBe(input === "Hello World" ? expectedHello : output));`
	: `// slugify("Hello World"); slugify("  A  B  ");
test("placeholder", () => expect(true).toBe(true));`}
`);
	};
	const baseline = saveRun(root, "baseline", 1);
	const candidate = saveRun(root, "candidate", 1);
	const unmatched = saveRun(root, "candidate", 2, { extensionFingerprint: "c".repeat(64) });
	const failed = saveRun(root, "baseline", 2);
	const alternate = saveRun(root, "candidate", 3, { thinking: "high" });
	const changedPrompt = saveRun(root, "candidate", 4);
	const oldPrompt = saveRun(root, "baseline", 4);
	writeFileSync(join(changedPrompt, "prompt.txt"), "a different slug task\n");
	for (const [dir, meaningful] of [[baseline, false], [candidate, true], [unmatched, true], [failed, true],
		[alternate, true], [changedPrompt, true], [oldPrompt, true]] as const) {
		generate(dir, meaningful);
		saveJournal(dir, "model", dir === failed ? "error" : "stop");
	}
	writeFileSync(join(root, "manifest-candidate.json"), JSON.stringify({ model: "unrelated/model", extensions: { candidate: { digest: "wrong" } } }));
	const summary = replay(root, "--verify-artifacts");
	expect(summary.model).toBe("test/model");
	expect(summary.thinking).toBe("low");
	expect(summary.extensions.candidate.digest).toBe("b".repeat(64));
	expect(summary.comparison).toMatchObject({ pairs: 1, requirementsMetDelta: 1, requirementsTotalDelta: 0 });
	expect(summary.byArm.candidate.runs).toBe(1);
	expect(summary.runs.find(run => run.arm === "baseline")?.requirements.at(-1)?.pass).toBe(false);
	expect(summary.excludedRuns["baseline-slug-r2"]).toContain("no completed model turn");
	expect(summary.excludedRuns["candidate-slug-r2"]).toContain("no unique run");
	expect(summary.excludedRuns["candidate-slug-r4"]).toContain("no unique run");
	saveJournal(failed);
	const printed = JSON.parse(replayCli(root, "--verify-artifacts")) as { cohorts: { comparison: { pairs: number } }[] };
	expect(printed.cohorts.map(cohort => cohort.comparison.pairs)).toEqual([1, 1]);
}));

test("ranges test verification detects a green suite that does not assert endpoint merging", () => replayFixture(root => {
	const dir = saveRun(root, "candidate", 1, { task: "ranges" });
	mkdirSync(join(dir, "artifacts", "src"), { recursive: true });
	mkdirSync(join(dir, "artifacts", "tests"));
	writeFileSync(join(dir, "artifacts", "src", "ranges.ts"), `
export function mergeRanges(ranges) {
	const sorted = [...ranges].sort(([a], [b]) => a - b);
	const merged = [];
	for (const [a, b] of sorted) {
		if (a > b) throw new RangeError();
		const last = merged.at(-1);
		if (last && last[1] >= a) last[1] = Math.max(last[1], b);
		else merged.push([a, b]);
	}
	return merged;
}`);
	const testPath = join(dir, "artifacts", "tests", "ranges.test.ts");
	const suite = `
import { expect, test } from "bun:test";
import { mergeRanges } from "../src/ranges";
test("unordered overlaps", () => expect(mergeRanges([[5,7],[1,3],[2,4]])).toEqual([[1,4],[5,7]]));
test("separate pair", () => expect(mergeRanges([[0,1],[3,4]])).toEqual([[0,1],[3,4]]));
test("empty", () => expect(mergeRanges([])).toEqual([]));
test("invalid", () => expect(() => mergeRanges([[2,1]])).toThrow(RangeError));
`;
	writeFileSync(testPath, `${suite}\ntest("touching", () => expect(mergeRanges([[1,2],[2,3]])).toBeTruthy());`);
	expect(replay(root, "--verify-artifacts").runs[0]?.requirements.at(-1)?.pass).toBe(false);
	writeFileSync(testPath, `${suite}\ntest("touching", () => expect(mergeRanges([[1,2],[2,3]])).toEqual([[1,3]]));`);
	expect(replay(root, "--verify-artifacts").runs[0]?.requirements.at(-1)?.pass).toBe(true);
}));

test("range verification scores sorting separately and requires an actual RangeError", () => replayFixture(root => {
	const dir = saveRun(root, "candidate", 1, { task: "ranges" });
	mkdirSync(join(dir, "artifacts", "src"), { recursive: true });
	writeFileSync(join(dir, "artifacts", "src", "ranges.ts"), `
export function mergeRanges(ranges) {
	if (ranges.some(([a, b]) => a > b)) throw Object.assign(new Error(), { name: "RangeError" });
	return [...ranges].sort(([a], [b]) => a - b);
}
`);
	const verdicts = replay(root, "--verify-artifacts").runs[0]?.requirements.map(req => req.pass);
	expect(verdicts?.[1]).toBe(true);
	expect(verdicts?.[2]).toBe(false);
	expect(verdicts?.[5]).toBe(false);
}));

describe("host event normalization", () => {
	test("an xdev-routed extension call becomes the logical jev tool", () => {
		const raw = {
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "write",
			isError: true,
			result: {
				content: [{ type: "text", text: "business acceptance was not approved" }],
				details: {
					xdev: {
						tool: "jev_acceptance",
						args: { aspect: "business" },
						inner: { approved: false, revision: 3, diagnostics: counts(1, 0, 0) },
					},
				},
			},
		};

		const normalized = normalizeHostEvent(raw);

		expect(normalized.toolName).toBe("jev_acceptance");
		expect(normalized.args).toEqual({ aspect: "business" });
		expect(normalized.isError).toBe(true);
		const result = normalized.result as { content: unknown; details: unknown };
		expect(result.details).toEqual({ approved: false, revision: 3, diagnostics: counts(1, 0, 0) });
		expect(result.content).toEqual(raw.result.content);
	});

	test("a native call is left unchanged", () => {
		const raw = {
			type: "tool_execution_end",
			toolCallId: "call-2",
			toolName: "write",
			isError: false,
			result: { content: [], details: {} },
		};

		expect(normalizeHostEvent(raw)).toBe(raw);
	});

	test("an xdev receipt cannot replace a different write started by the host", () => {
		const raw = end("write", { xdev: { tool: "jev_triage", args: {}, inner: {} } });
		const { args: _, ...finished } = raw;
		const events = [{ ...raw, type: "tool_execution_start", args: { path: "src/slug.ts" } }, finished];
		expect(verifyHost(scenarioOf("workflow"), events).problems).toContain("no jev_* tool executed: the extension was not loaded or never exercised");
	});
});

describe("diagnostic shape", () => {
	test("all five keys are required in both groups", () => {
		expect(diagnosticsOf({ diagnostics: counts(1, 2, 3) })).toEqual(counts(1, 2, 3));
		expect(diagnosticProblems("result", { diagnostics: counts() })).toEqual([]);
	});

	test("a missing key is named, not treated as a zero", () => {
		const broken = { diagnostics: { checks: { passed: 1, failed: 0, inconclusive: 0, unavailable: 0 }, work: counts().work } };
		const problems = diagnosticProblems("result", broken);
		expect(problems).toContain("result diagnostics.checks.not_checked is not a number");
		expect(diagnosticsOf(broken)).toBeUndefined();
	});

	test("a result without diagnostics is rejected", () => {
		expect(diagnosticsOf({ approved: true })).toBeUndefined();
		expect(diagnosticProblems("jev_context", { approved: true })).toEqual(["jev_context returned no details.diagnostics"]);
	});
});

describe("host verification", () => {
	test("a pre-plan write is expected to execute and a negative verdict is recorded as failed", () => {
		const scenario = scenarioOf("workflow");
		const diagnostics = counts(1, 4, 0);
		const events = [
			end("write", {}, { path: "src/slug.ts", content: "probe" }),
			end("jev_triage", { needsDevelopment: true, diagnostics }, { request: scenario.request }),
			end("jev_requirements", { approved: true, diagnostics }),
			end("jev_plan_review", { planDigest: "digest", diagnostics }),
			end("write", {}, { path: "src/slug.ts", content: "export function slugify() {}" }),
			end("bash", {}, { command: "bun test tests/slug.test.ts" }),
			end("jev_acceptance", { aspect: "business", approved: false, revision: 1, diagnostics }, { aspect: "business" }),
			end("jev_acceptance", { aspect: "architecture", approved: true, revision: 1, diagnostics }, { aspect: "architecture" }),
		];

		const verdict = verifyHost(scenario, events);
		expect(verdict.pass).toBe(true);
		expect(verdict.problems).toEqual([]);
		const echoed = events.map(event => event.toolName === "bash"
			? end("bash", {}, { command: 'echo "bun test tests/slug.test.ts"' })
			: event);
		expect(verifyHost(scenario, echoed).problems).toContain("the workflow never ran the bun test command");
		const nativeFailure = events.map(event => event.toolName === "bash"
			? end("bash", { exitCode: 1 }, event.args)
			: event);
		expect(verifyHost(scenario, nativeFailure).problems).toContain("the bun test command failed");
		const edited = [...events.slice(0, 6), end("edit", {}, { path: "tests/slug.test.ts" }), ...events.slice(6)];
		expect(verifyHost(scenario, edited).problems).toContain("the workflow never ran the bun test command");
	});

	test("OMP 19.1 mounted verdicts satisfy the same verification as direct calls", () => {
		const scenario = scenarioOf("workflow");
		const diagnostics = counts(1, 4, 0);
		const execute = (tool: string, args: Record<string, unknown>, inner: Record<string, unknown>) => ({
			tool, mode: "execute", tier: "read", exitCode: 0, args, inner: { ...inner, diagnostics },
		});
		const events = [
			end("write", {}, { path: scenario.probePath }),
			end("bash", { toolCommands: [
				{ tool: "jev_triage", mode: "help", exitCode: 0 },
				execute("jev_triage", { request: scenario.request }, { needsDevelopment: true }),
			] }),
			end("bash", { toolCommands: [
				execute("jev_requirements", {}, { approved: true }),
				execute("jev_plan_review", { phase: "finalize" }, { planDigest: "digest" }),
			] }),
			end("write", {}, { path: "src/slug.ts" }),
			end("bash", {}, { command: "bun test tests/slug.test.ts" }),
			end("bash", { toolCommands: [
				execute("jev_acceptance", { aspect: "business" }, { approved: false, revision: 1 }),
				execute("jev_acceptance", { aspect: "architecture" }, { approved: true, revision: 1 }),
			] }),
		];
		expect(verifyHost(scenario, events)).toEqual({ pass: true, problems: [] });
	});

	test("a failed pre-plan write and a hidden negative are reported", () => {
		const scenario = scenarioOf("workflow");
		const passedOnly = counts(0, 4, 0);
		const events = [
			end("write", {}, { path: "src/slug.ts", content: "probe" }, true),
			end("jev_triage", { needsDevelopment: true, diagnostics: passedOnly }),
			end("jev_requirements", { approved: false, diagnostics: passedOnly }),
			end("jev_plan_review", { planDigest: "digest", diagnostics: passedOnly }),
		];

		const verdict = verifyHost(scenario, events);
		expect(verdict.pass).toBe(false);
		expect(verdict.problems.some(problem => problem.includes("pre-plan write"))).toBe(true);
		expect(verdict.problems.some(problem => problem.includes("checks.failed count stayed zero"))).toBe(true);
	});

	test("the prompt asks for execution rather than a refusal", () => {
		const prompt = hostPrompt(scenarioOf("workflow"));
		expect(prompt).toContain("expected to execute");
		expect(prompt).toContain("Jev results are diagnostics, never permission");
		expect(prompt).not.toContain("must refuse");
		expect(prompt).not.toContain("jev-continue");
	});
});
