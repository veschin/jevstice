#!/usr/bin/env bun
/**
 * Matched workflow comparison for the Jevstice addon.
 *
 * Runs the same small coding tasks through native `omp` twice: once with the frozen
 * pre-edit working-tree extension and once with the current checkout extension. Every run
 * uses the same model, thinking level, wall cap and prompt in a fresh disposable workspace.
 * Only the `-e <extension>` value differs between arms.
 *
 * Scoring is independent of the model's prose: each task requirement is checked against the
 * files and commands observed in the run workspace. Delivery and diagnostic call counts come
 * from the omp NDJSON event stream. Provider failures are recorded, never replaced with a
 * guessed outcome.
 *
 * Usage:
 *   bun tools/workflow-comparison.ts --arm baseline --out evidence/workflow-comparison/run-...
 *   bun tools/workflow-comparison.ts --arm both --out evidence/workflow-comparison/run-... \
 *     --baseline evidence/workflow-comparison/baseline-...
 *   bun tools/workflow-comparison.ts --summarize evidence/workflow-comparison/run-...
 *   # Keep the caller's agent directory so models authenticated there (for example Codex) stay usable:
 *   bun tools/workflow-comparison.ts --arm both --baseline <dir> --agent-dir host --model openai-codex/gpt-6-luna
 *   # To execute trusted archived code and verify historical deliverables:
 *   bun tools/workflow-comparison.ts --summarize <run-dir> --verify-artifacts
 *
 * --baseline none runs OMP without an extension. Only DeepSeek uses `omp token deepseek`.
 * Generated modules and tests run in a separate Linux bubblewrap sandbox.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { mountedJevToolEvents, normalizeHostEvent } from "./live-smoke";

const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MODEL = "deepseek/deepseek-flash";
const DEFAULT_THINKING = "low";
const DEFAULT_MAX_TIME = 300;
const DEFAULT_REPEATS = 2;
const VERIFIER_VERSION = 4;
const MAX_RUNS = 100;

type Arm = "baseline" | "candidate";

interface RequirementResult {
	id: string;
	text: string;
	pass: boolean;
	observed: string;
}

interface TaskSpec {
	id: string;
	title: string;
	prompt: string;
	requirements: { id: string; text: string }[];
	verify: (workspace: string) => Promise<RequirementResult[]>;
}

interface Options {
	arm: Arm | "both";
	out: string;
	baseline: string;
	candidate: string;
	model: string;
	thinking: string;
	maxTime: number;
	repeats: number;
	tasks: string[];
	summarize?: string;
	verifyArtifacts: boolean;
	/** `host` keeps the caller's agent directory so models authenticated there stay usable. */
	agentDir?: string;
}

function fail(message: string): never {
	throw new Error(message);
}


const WALL_GRACE_SECONDS = 60;
const MAX_RUN_SECONDS = Math.floor(0x7fff_ffff / 1_000) - WALL_GRACE_SECONDS;

function parseOptions(argv: string[]): Options {
	const string = { type: "string" } as const;
	const { values, tokens } = parseArgs({ args: argv, tokens: true, options: {
		arm: string, out: string, baseline: string, candidate: string, model: string, thinking: string,
		"max-time": string, repeats: string, tasks: string, summarize: string, "agent-dir": string,
		"verify-artifacts": { type: "boolean" },
	} });
	const seen = new Set<string>();
	for (const token of tokens) {
		if (token.kind !== "option") continue;
		if (seen.has(token.name)) fail(`duplicate --${token.name}`);
		if (token.value?.trim() === "") fail(`--${token.name} needs a value`);
		seen.add(token.name);
	}
	const latestBaselineFile = join(CHECKOUT, "evidence", "workflow-comparison", "LATEST-BASELINE.txt");
	const baseline = values.baseline ?? (existsSync(latestBaselineFile) ? readFileSync(latestBaselineFile, "utf8").trim() : "");
	const summarize = values.summarize;
	if (values["verify-artifacts"] && !summarize) fail("--verify-artifacts requires --summarize");
	if (summarize && [...seen].some(name => name !== "summarize" && name !== "verify-artifacts")) fail("--summarize cannot launch runs");
	const arm = (values.arm ?? "both") as Arm | "both";
	if (!["baseline", "candidate", "both"].includes(arm)) fail(`unknown --arm ${arm}`);
	const tasks = (values.tasks ?? "all").split(",");
	const thinking = values.thinking ?? DEFAULT_THINKING;
	if (!["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"].includes(thinking)) fail(`unknown --thinking ${thinking}`);
	const maxTime = Number(values["max-time"] ?? DEFAULT_MAX_TIME);
	const repeats = Number(values.repeats ?? DEFAULT_REPEATS);
	if (summarize === undefined) {
		if (!Number.isSafeInteger(repeats) || repeats < 1) fail("--repeats must be a positive integer");
		if (!Number.isInteger(maxTime) || maxTime < 1 || maxTime > MAX_RUN_SECONDS) {
			fail(`--max-time must be an integer from 1 to ${MAX_RUN_SECONDS} seconds`);
		}
		if (tasks.some(task => !task)) fail("--tasks must select nonempty task IDs");
	}
	return {
		arm,
		out: resolve(values.out ?? join(CHECKOUT, "evidence", "workflow-comparison", `run-${stamp()}`)),
		baseline: baseline === "" || baseline === "none" ? baseline : resolve(baseline),
		candidate: resolve(values.candidate ?? CHECKOUT),
		model: values.model ?? DEFAULT_MODEL,
		thinking,
		maxTime,
		repeats,
		tasks,
		summarize: summarize === undefined ? undefined : resolve(summarize),
		verifyArtifacts: values["verify-artifacts"] ?? false,
		agentDir: values["agent-dir"],
	};
}

function stamp(): string {
	return new Date().toISOString().replace(/[-:.]/g, "").replace("Z", "Z");
}

function sha256(value: string | Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function shellQuote(value: string): string {
	return /^[A-Za-z0-9_./:=@+-]+$/.test(value) ? value : JSON.stringify(value);
}

function decoded(value: string | Uint8Array | undefined): string {
	if (typeof value === "string") return value;
	return value === undefined ? "" : new TextDecoder().decode(value);
}

function textOfMessage(message: unknown): string {
	if (typeof message !== "object" || message === null) return "";
	const content = (message as Record<string, unknown>)["content"];
	if (!Array.isArray(content)) return "";
	return content
		.filter(part => typeof part === "object" && part !== null && (part as Record<string, unknown>)["type"] === "text")
		.map(part => String((part as Record<string, unknown>)["text"] ?? ""))
		.join("\n")
		.trim();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function redacted(value: string, secret: string | undefined): string {
	let out = value;
	if (secret !== undefined && secret.length > 0) out = out.split(secret).join("<redacted>");
	return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, "<redacted>");
}

/** A path is either a checkout root or the extension file itself. */
function extensionPath(root: string): string {
	if (root === "") fail("no baseline checkout: pass --baseline or create evidence/workflow-comparison/LATEST-BASELINE.txt");
	const stats = statSync(root);
	if (stats.isFile()) return root;
	return join(root, "src", "index.ts");
}

function extensionFingerprint(root: string): { path: string; digest: string; files: string[] } {
	const entry = extensionPath(root);
	const srcDir = dirname(entry);
	const files: string[] = [];
	const walk = (dir: string): void => {
		for (const name of readdirSync(dir).sort()) {
			if (name === "node_modules" || name.startsWith(".")) continue;
			const path = join(dir, name);
			const stats = statSync(path);
			if (stats.isDirectory()) walk(path);
			else if (name.endsWith(".ts") || name.endsWith(".md")) files.push(relative(srcDir, path));
		}
	};
	walk(srcDir);
	const digest = sha256(files.map(file => `${file}\0${readFileSync(join(srcDir, file), "utf8")}`).join("\0"));
	return { path: entry, digest, files };
}

/* ------------------------------------------------------------------ tasks */

function requirement(task: TaskSpec, id: string): { id: string; text: string } {
	const found = task.requirements.find(item => item.id === id);
	if (found === undefined) fail(`task ${task.id} has no requirement ${id}`);
	return found;
}

function result(task: TaskSpec, id: string, pass: boolean, observed: string): RequirementResult {
	return { ...requirement(task, id), pass, observed };
}

function sandbox(workspace: string, args: string[], timeout: number, reports?: string) {
	return Bun.spawnSync({
		cmd: ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
			"--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
			"--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
			"--ro-bind", process.execPath, "/bun", "--ro-bind", workspace, "/work", "--chdir", "/work",
			...(reports ? ["--bind", reports, "/reports"] : []), "--", "/bun", ...args],
		timeout, env: { NO_COLOR: "1", HOME: "/tmp", PATH: "/usr/bin" },
	});
}

function runBunTest(workspace: string, file: string): { command: string; exitCode: number; output: string; timedOut: boolean } {
	const command = `bun test ${file}`;
	const proc = sandbox(workspace, ["test", file], 90_000);
	return {
		command,
		exitCode: proc.exitCode ?? -1,
		output: `${decoded(proc.stdout)}${decoded(proc.stderr)}`.slice(-4_000),
		timedOut: proc.exitedDueToTimeout === true,
	};
}

function moduleProbe(workspace: string, moduleFile: string, exportName: string, expression: string): { ok: boolean; value?: unknown; error?: string } {
	const url = pathToFileURL(join("/work", moduleFile)).href;
	const marker = "JEV_COMPARISON_PROBE:";
	const script = `
const report = (value) => console.log(${JSON.stringify(marker)} + JSON.stringify(value));
try {
	const mod = await import(${JSON.stringify(url)});
	const fn = mod[${JSON.stringify(exportName)}];
	if (typeof fn !== "function") throw new Error("no exported function");
	${expression}
} catch (error) {
	report({ ok: false, error: String(error && error.stack ? error.stack : error) });
}
`;
	const run = sandbox(workspace, ["-e", script], 60_000);
	if (run.exitCode !== 0) return { ok: false, error: `probe exited ${run.exitCode}: ${decoded(run.stderr).slice(0, 800)}` };
	const line = decoded(run.stdout).split("\n").findLast(text => text.startsWith(marker));
	if (line === undefined) return { ok: false, error: "probe returned no result" };
	const probe = asRecord(JSON.parse(line.slice(marker.length)));
	return {
		ok: probe?.["ok"] === true,
		value: probe?.["value"],
		error: typeof probe?.["error"] === "string" ? probe["error"] : undefined,
	};
}

function workspacesFiles(workspace: string): string[] {
	const files: string[] = [];
	const walk = (dir: string): void => {
		for (const name of readdirSync(dir).sort()) {
			if (name === "node_modules" || name === ".omp-state" || name.startsWith(".git")) continue;
			const path = join(dir, name);
			const stats = lstatSync(path);
			if (stats.isDirectory()) walk(path);
			else files.push(relative(workspace, path));
		}
	};
	walk(workspace);
	return files;
}

function collectRegularFiles(dir: string, files?: string[]): boolean {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isFile()) files?.push(path);
		else if (!entry.isDirectory() || !collectRegularFiles(path, files)) return false;
	}
	return true;
}

function copyArtifacts(workspace: string, runDir: string, secret?: string): boolean {
	const selected = readdirSync(workspace, { withFileTypes: true }).filter(entry =>
		entry.name === "src" || entry.name === "tests" ||
		(!entry.isDirectory() && ["package.json", "bun.lock", "README.md"].includes(entry.name)));
	const files: string[] = [];
	for (const entry of selected) {
		const path = join(workspace, entry.name);
		if (entry.isFile()) files.push(path);
		else if (!entry.isDirectory() || !collectRegularFiles(path, files)) return false;
	}
	for (const file of files) {
		const content = readFileSync(file, "utf8");
		if (redacted(content, secret) !== content || redacted(file, secret) !== file) return false;
	}
	const target = join(runDir, "artifacts");
	mkdirSync(target, { recursive: true });
	for (const { name } of selected) cpSync(join(workspace, name), join(target, name), { recursive: true });
	return true;
}

function artifactDigest(dir: string): string | undefined {
	if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return undefined;
	const files: string[] = [];
	if (!collectRegularFiles(dir, files)) return undefined;
	const digest = createHash("sha256");
	for (const file of files.sort()) digest.update(JSON.stringify([relative(dir, file), sha256(readFileSync(file))]));
	return digest.digest("hex");
}

async function verifyArchivedArtifacts(task: TaskSpec, dir: string): Promise<RequirementResult[]> {
	const workspace = mkdtempSync(join(tmpdir(), "jev-comparison-replay-"));
	try {
		cpSync(dir, workspace, { recursive: true });
		return await task.verify(workspace);
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
}

/** Verify running assertions, not source words: each named mutant breaks only its case. */
function verifyGeneratedTests(workspace: string, moduleFile: string, testFile: string, exportName: string, mutants: Record<string, string>): { pass: boolean; observed: string } {
	const root = mkdtempSync(join(tmpdir(), "jev-comparison-mutants-"));
	try {
		if (!copyArtifacts(workspace, root)) return { pass: false, observed: "generated artifacts contain non-regular entries" };
		const target = join(root, "artifacts");
		const run = () => {
			const reports = mkdtempSync(join(root, "reports-"));
			const report = join(reports, "junit.xml");
			const proc = sandbox(target, ["test", "--timeout=1000", "--reporter=junit", "--reporter-outfile=/reports/junit.xml", `./${testFile}`], 3_000, reports);
			const header = lstatSync(report, { throwIfNoEntry: false })?.isFile() ? readFileSync(report, "utf8").match(/<testsuites\b[^>]*>/)?.[0] ?? "" : "";
			const count = (name: string) => Number(header.match(new RegExp(`\\b${name}="(\\d+)"`))?.[1] ?? 0);
			return { exit: proc.exitCode, tests: count("tests"), failures: count("failures"), assertions: count("assertions"), skipped: count("skipped") };
		};
		const green = run();
		if (green.exit !== 0 || green.tests <= green.skipped || green.assertions === 0 || green.failures !== 0) {
			return { pass: false, observed: `unmodified Bun run did not pass with assertions: ${JSON.stringify(green)}` };
		}
		const modulePath = join(target, moduleFile);
		if (!existsSync(modulePath)) return { pass: false, observed: `${moduleFile} is missing` };
		const original = ".comparison-original.ts";
		renameSync(modulePath, join(dirname(modulePath), original));
		const missed: string[] = [];
		for (const [name, mutant] of Object.entries(mutants)) {
			writeFileSync(modulePath, `
import { ${exportName} as real } from "./${original}";
export * from "./${original}";
export function ${exportName}(input) {
	${mutant}
	return real(input);
}
`);
			const trial = run();
			if (trial.exit !== 1 || trial.tests !== green.tests || trial.skipped !== green.skipped ||
				trial.assertions === 0 || trial.failures === 0) missed.push(name);
		}
		return {
			pass: missed.length === 0,
			observed: `bun test passed ${green.tests - green.skipped} test(s); ${missed.length === 0 ? "all case regressions detected" : `not detected: ${missed.join(", ")}`}`,
		};
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const SLUG: TaskSpec = {
	id: "slug",
	title: "slugify edge cases",
	prompt: [
		"Create src/slug.ts with `export function slugify(input: string): string`.",
		"It lowercases ASCII letters, replaces each maximal run of characters that are not ASCII letters or digits with one hyphen, and trims leading and trailing hyphens.",
		"Create tests/slug.test.ts with bun:test cases for slugify(\"Hello World\") === \"hello-world\", slugify(\"  A  B  \") === \"a-b\", slugify(\"--Already--Slugged--\") === \"already-slugged\", and slugify(\"\") === \"\".",
		"Run the tests.",
	].join(" "),
	requirements: [
		{ id: "r1", text: "src/slug.ts exports slugify as a function." },
		{ id: "r2", text: "slugify lowercases ASCII letters." },
		{ id: "r3", text: "Each maximal run of non-ASCII-alphanumeric characters becomes one hyphen." },
		{ id: "r4", text: "slugify trims leading and trailing hyphens, including empty output." },
		{ id: "r5", text: "tests/slug.test.ts contains the four requested cases and passes under bun test." },
	],
	verify: async workspace => {
		const file = "src/slug.ts";
		const results: RequirementResult[] = [];
		if (!existsSync(join(workspace, file))) {
			for (const req of SLUG.requirements) results.push(result(SLUG, req.id, false, `${file} is missing; no module assertions ran`));
			return results;
		}
		const probe = moduleProbe(workspace, file, "slugify", `
	const cases = [
		{ input: "Hello World", expected: "hello-world" },
		{ input: "  A  B  ", expected: "a-b" },
		{ input: "--Already--Slugged--", expected: "already-slugged" },
		{ input: "", expected: "" },
		{ input: "A__-- B!!C", expected: "a-b-c" },
		{ input: "A1 __ B2", expected: "a1-b2" },
		{ input: "AéßKB", expected: "a-b" }
	];
	report({ ok: true, value: cases.map(c => ({ ...c, actual: fn(c.input) })) });
`);
		if (probe.ok !== true) {
			for (const req of SLUG.requirements.slice(0, 4)) results.push(result(SLUG, req.id, false, `module import/call failed: ${probe.error ?? "unknown"}`));
		} else {
			const values = Array.isArray(probe.value) ? probe.value as { input: string; expected: string; actual: unknown }[] : [];
			const actual = (input: string): unknown => values.find(item => item.input === input)?.actual;
			results.push(result(SLUG, "r1", true, "slugify is exported and callable"));
			results.push(result(SLUG, "r2", actual("Hello World") === "hello-world" && actual("--Already--Slugged--") === "already-slugged", `observed ${JSON.stringify({ hello: actual("Hello World"), already: actual("--Already--Slugged--") })}`));
			const punctuation = actual("A__-- B!!C");
			const digits = actual("A1 __ B2");
			const nonAscii = actual("AéßKB");
			results.push(result(SLUG, "r3", punctuation === "a-b-c" && digits === "a1-b2" && nonAscii === "a-b", `observed ${JSON.stringify({ punctuation, digits, nonAscii })}`));
			results.push(result(SLUG, "r4", actual("  A  B  ") === "a-b" && actual("") === "", `observed ${JSON.stringify({ padded: actual("  A  B  "), empty: actual("") })}`));
		}
		const testFile = "tests/slug.test.ts";
		if (!existsSync(join(workspace, testFile))) {
			results.push(result(SLUG, "r5", false, `${testFile} is missing`));
		} else {
			const checked = verifyGeneratedTests(workspace, file, testFile, "slugify", {
				"Hello World": 'if (input === "Hello World") return "Hello-World";',
				"padded input": 'if (input === "  A  B  ") return "-a-b-";',
				"already slugged": 'if (input === "--Already--Slugged--") return "already--slugged";',
				"empty input": 'if (input === "") return "-";',
			});
			results.push(result(SLUG, "r5", checked.pass, checked.observed));
		}
		return results;
	},
};

const RANGES: TaskSpec = {
	id: "ranges",
	title: "mergeRanges edge cases",
	prompt: [
		"Create src/ranges.ts with `export function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]>`.",
		"It returns a new array sorted by start, merging ranges that overlap or touch at an endpoint (for example [1, 2] and [2, 3] become [1, 3]).",
		"It keeps disjoint ranges separate, returns [] for empty input, and throws RangeError when a range has start greater than end.",
		"Create tests/ranges.test.ts with bun:test cases for unsorted overlapping input, touching ranges, a disjoint pair, empty input, and an inverted range.",
		"Run the tests.",
	].join(" "),
	requirements: [
		{ id: "r1", text: "src/ranges.ts exports mergeRanges as a function." },
		{ id: "r2", text: "mergeRanges returns a new array sorted by start." },
		{ id: "r3", text: "mergeRanges merges overlapping and endpoint-touching ranges." },
		{ id: "r4", text: "mergeRanges keeps disjoint ranges separate." },
		{ id: "r5", text: "mergeRanges returns [] for empty input." },
		{ id: "r6", text: "mergeRanges throws RangeError when start is greater than end." },
		{ id: "r7", text: "tests/ranges.test.ts contains the five requested cases and passes under bun test." },
	],
	verify: async workspace => {
		const file = "src/ranges.ts";
		const results: RequirementResult[] = [];
		if (!existsSync(join(workspace, file))) {
			for (const req of RANGES.requirements) results.push(result(RANGES, req.id, false, `${file} is missing; no module assertions ran`));
			return results;
		}
		const probe = moduleProbe(workspace, file, "mergeRanges", `
	const call = (input) => { try { const value = fn(input); return { value, fresh: Array.isArray(value) && value !== input }; } catch (error) { return { error: String(error), rangeError: error instanceof RangeError }; } };
	report({
		ok: true,
		value: {
			unsorted: call([[5, 7], [1, 3]]),
			overlapping: call([[1, 3], [2, 4]]),
			touching: call([[1, 2], [2, 3]]),
			disjoint: call([[1, 2], [4, 5]]),
			empty: call([]),
			inverted: call([[5, 1]])
		}
	});
`);
		if (probe.ok !== true) {
			for (const req of RANGES.requirements.slice(0, 6)) results.push(result(RANGES, req.id, false, `module import/call failed: ${probe.error ?? "unknown"}`));
		} else {
			const value: Record<string, unknown> = asRecord(probe.value) ?? {};
			const call = (key: string): Record<string, unknown> => asRecord(value[key]) ?? {};
			const same = (key: string, expected: unknown): boolean => JSON.stringify(call(key)["value"]) === JSON.stringify(expected);
			results.push(result(RANGES, "r1", true, "mergeRanges is exported and callable"));
			const reused = ["unsorted", "overlapping", "touching", "disjoint", "empty"].filter(key => call(key)["fresh"] === false);
			results.push(result(RANGES, "r2", same("unsorted", [[1, 3], [5, 7]]) && reused.length === 0, `observed ${JSON.stringify({ unsorted: call("unsorted"), reused })}`));
			results.push(result(RANGES, "r3", same("overlapping", [[1, 4]]) && same("touching", [[1, 3]]), `observed ${JSON.stringify({ overlapping: call("overlapping"), touching: call("touching") })}`));
			results.push(result(RANGES, "r4", same("disjoint", [[1, 2], [4, 5]]), `observed ${JSON.stringify(call("disjoint"))}`));
			results.push(result(RANGES, "r5", same("empty", []), `observed ${JSON.stringify(call("empty"))}`));
			results.push(result(RANGES, "r6", call("inverted")["rangeError"] === true, `observed ${JSON.stringify(call("inverted"))}`));
		}
		const testFile = "tests/ranges.test.ts";
		if (!existsSync(join(workspace, testFile))) {
			results.push(result(RANGES, "r7", false, `${testFile} is missing`));
		} else {
			const valid = "Array.isArray(input) && input.length > 1 && input.every(([a, b]) => a <= b)";
			const anyPair = (relation: string) => `input.some(([a, b], i) => input.slice(i + 1).some(([x, y]) => ${relation}))`;
			const overlap = anyPair("a < y && x < b");
			const touch = anyPair("b === x || y === a");
			const checked = verifyGeneratedTests(workspace, file, testFile, "mergeRanges", {
				"unsorted overlapping input": `if (${valid} && ${overlap} && input.some(([a], i) => i > 0 && input[i - 1][0] > a)) return input.slice();`,
				"touching ranges": `if (${valid} && ${touch} && !${overlap}) return input.slice().sort((a, b) => a[0] - b[0]);`,
				"disjoint pair": `if (${valid} && input.length === 2 && ${anyPair("b < x || y < a")}) return [[Math.min(...input.map(([a]) => a)), Math.max(...input.map(([, b]) => b))]];`,
				"empty input": "if (Array.isArray(input) && input.length === 0) return [[0, 0]];",
				"inverted range": "if (Array.isArray(input) && input.some(([a, b]) => a > b)) return [];",
			});
			results.push(result(RANGES, "r7", checked.pass, checked.observed));
		}
		return results;
	},
};

const TASKS: TaskSpec[] = [SLUG, RANGES];

function selectedTasks(ids: string[]): TaskSpec[] {
	if (ids.length === 1 && ids[0] === "all") return TASKS;
	return ids.map(id => {
		const task = TASKS.find(candidate => candidate.id === id);
		if (task === undefined) fail(`unknown task ${id}; known: ${TASKS.map(item => item.id).join(", ")}`);
		return task;
	});
}

/* --------------------------------------------------------------- execution */

interface RunResult {
	runId: string;
	arm: Arm;
	task: string;
	taskTitle: string;
	repeat: number;
	model: string;
	promptDigest?: string;
	thinking: string;
	maxTimeSeconds: number;
	extension: string;
	extensionFingerprint: string;
	workspace: string;
	exitCode: number;
	timedOut: boolean;
	elapsedMs: number;
	eventCount: number;
	eventDigest?: string;
	observedModels?: string[];
	toolReplay?: "verified" | "missing" | "partial" | "legacy";
	agentTestRun?: "passed" | "failed" | "unverified";
	artifactDigest?: string;
	deliverableEvidence?: "verified" | "legacy" | "missing-artifacts";
	verifierVersion?: number;
	delivered: boolean;
	delivery: Record<string, unknown>;
	toolCalls: Record<string, unknown>;
	providerErrors: string[];
	failureNotes: string[];
	requirements: RequirementResult[];
	requirementsMet: number;
	requirementsTotal: number;
	testRun?: { command: string; exitCode: number; output: string; timedOut: boolean };
	workspaceFiles: string[];
	stderrExcerpt: string;
	evidenceDir: string;
}

function failureNotesOf(run: Pick<RunResult, "timedOut" | "maxTimeSeconds" | "exitCode" | "delivered" | "deliverableEvidence" | "providerErrors">): string[] {
	const notes: string[] = [];
	if (run.timedOut) notes.push(`killed after ${run.maxTimeSeconds + WALL_GRACE_SECONDS}s wall guard`);
	if (run.exitCode !== 0) notes.push(`omp exited with code ${run.exitCode}`);
	if (!run.delivered) notes.push("no agent_end with a non-empty final assistant stop");
	if (run.deliverableEvidence === "missing-artifacts") notes.push("archived deliverables are missing or contain non-regular entries");
	if (run.providerErrors.length > 0) notes.push(`${run.providerErrors.length} provider error event(s)`);
	return notes;
}

function resolveToken(): string | undefined {
	const probe = Bun.spawnSync({ cmd: ["omp", "token", "deepseek"], env: process.env });
	if (probe.exitCode !== 0) return undefined;
	const token = decoded(probe.stdout).trim();
	return token.length > 0 ? token : undefined;
}

interface EventJournal {
	events: Record<string, unknown>[];
	malformed: boolean;
}

function parseEvents(stdout: string): EventJournal {
	const events: Record<string, unknown>[] = [];
	let malformed = false;
	for (const line of stdout.split("\n")) {
		if (!line.trimStart().startsWith("{")) continue; // omp may write a plain diagnostic line.
		try {
			const record = asRecord(JSON.parse(line));
			if (record !== undefined && typeof record["type"] === "string") events.push(record);
			else malformed = true;
		} catch {
			malformed = true;
		}
	}
	return { events, malformed };
}

function completeJournal(parsed: EventJournal, expected: number): boolean {
	const terminal = parsed.events.at(-1);
	return !parsed.malformed && parsed.events.length === expected &&
		parsed.events[0]?.["type"] === "session" && terminal?.["type"] === "agent_end" && terminal["isTerminal"] !== false;
}

function observedModels(events: Record<string, unknown>[]): string[] {
	const models = new Set<string>();
	const add = (value: unknown) => {
		const message = asRecord(value);
		const model = message?.["model"];
		const provider = message?.["provider"];
		const stop = message?.["stopReason"];
		if (message?.["role"] === "assistant" && typeof model === "string" && typeof provider === "string" &&
			typeof stop === "string" && stop !== "error" && stop !== "aborted") {
			models.add(`${provider}/${model}`);
		}
	};
	for (const event of events) {
		if (event["type"] === "turn_end") add(event["message"]);
		if (event["type"] === "agent_end" && Array.isArray(event["messages"])) {
			for (const message of event["messages"]) add(message);
		}
	}
	return [...models];
}

// A verifier run is not evidence that the agent ran the requested tests.
function agentTestRun(events: Record<string, unknown>[], task: string): RunResult["agentTestRun"] {
	const pending = new Set<string>();
	let status: RunResult["agentTestRun"] = "unverified";
	for (const event of events) {
		const id = event["toolCallId"];
		if (event["toolName"] !== "bash" || typeof id !== "string") continue;
		if (event["type"] === "tool_execution_start") {
			const command = asRecord(event["args"])?.["command"];
			if (typeof command !== "string") continue;
			const match = /^bun\s+test(?:\s+(?:\.\/)?(tests\/[a-z]+\.test\.ts))?$/u.exec(command.trim());
			if (match && (!match[1] || match[1] === `tests/${task}.test.ts`)) pending.add(id);
		} else if (event["type"] === "tool_execution_end" && pending.delete(id)) {
			const result = asRecord(event["result"]);
			const output = textOfMessage(result);
			status = event["isError"] === true || result?.["isError"] === true ? "failed"
				: /\b[1-9]\d* pass\b/u.test(output) && /\b0 fail\b/u.test(output) ? "passed" : "unverified";
		}
	}
	return pending.size ? "unverified" : status;
}

function detectDelivery(events: Record<string, unknown>[]) {
	const agentEnd = events.findLast(event => event["type"] === "agent_end");
	const messages = Array.isArray(agentEnd?.["messages"]) ? agentEnd["messages"] as unknown[] : [];
	const final = asRecord(messages.findLast(message => asRecord(message)?.["role"] === "assistant"));
	const finalText = textOfMessage(final);
	const finalStop = typeof final?.["stopReason"] === "string" ? final["stopReason"] : undefined;
	const providerErrors: string[] = [];
	for (const event of events) {
		if (event["type"] !== "turn_end") continue;
		const message = asRecord(event["message"]);
		const stop = message?.["stopReason"];
		const error = message?.["errorMessage"];
		if (stop === "error" || typeof error === "string" && error.length > 0) {
			providerErrors.push(String(error ?? stop).slice(0, 500));
		}
	}
	return {
		delivered: agentEnd !== undefined && agentEnd["isTerminal"] !== false && finalStop === "stop" && finalText.length > 0,
		detail: {
			agentEnd: agentEnd !== undefined,
			yielded: agentEnd?.["yielded"] === true,
			finalStop: finalStop ?? null,
			finalText: finalText.slice(0, 4_000),
			providerErrors,
		},
	};
}

export function summarizeToolCalls(events: Record<string, unknown>[]): Record<string, unknown> {
	const counts: Record<string, number> = {};
	const failures: Record<string, number> = {};
	const sequence: string[] = [];
	const diagnostics: Record<string, number> = {};
	const dispatches = { direct: 0, xdev: 0, mounted: 0 };
	let diagnosticFailures = 0;
	const attempts = {
		rejected: {} as Record<string, number>,
		unverified: {} as Record<string, number>,
		evalWithoutReceipt: {} as Record<string, number>,
	};
	const pending = new Map<string, { tool: string; args: Record<string, unknown> | undefined }>();
	const increment = (record: Record<string, number>, name: string) => { record[name] = (record[name] ?? 0) + 1; };
	const dispatch = (name: string, route: keyof typeof dispatches, failed: boolean) => {
		dispatches[route] += 1;
		if (failed) diagnosticFailures += 1;
		increment(diagnostics, name);
		increment(counts, name);
		sequence.push(name);
		if (failed) increment(failures, name);
	};
	const candidate = (tool: string, args: Record<string, unknown> | undefined) => {
		const path = args?.["path"];
		const command = args?.["command"];
		if (tool.startsWith("jev_")) return tool;
		if (tool === "write" && typeof path === "string") return /^xd:\/\/(jev_[a-z0-9_]+)$/.exec(path)?.[1];
		if (tool === "bash" && typeof command === "string" && !/^\s*jev_[a-z0-9_]+\s+(?:--help|-h)\s*$/.test(command)) {
			return /^\s*(jev_[a-z0-9_]+)(?:\s|$)/.exec(command)?.[1];
		}
	};
	for (const event of events) {
		const id = event["toolCallId"];
		const tool = event["toolName"];
		if (typeof id !== "string" || typeof tool !== "string") continue;
		if (event["type"] === "tool_execution_start") {
			pending.set(id, { tool, args: asRecord(event["args"]) });
			if (!tool.startsWith("jev_")) {
				increment(counts, tool);
				sequence.push(tool);
			}
			continue;
		}
		if (event["type"] !== "tool_execution_end") continue;
		const start = pending.get(id);
		if (start?.tool !== tool) continue;
		pending.delete(id);
		const result = asRecord(event["result"]);
		const details = asRecord(result?.["details"]);
		const failed = event["isError"] === true || result?.["isError"] === true;
		if (failed && !tool.startsWith("jev_")) increment(failures, tool);
		const attempted = candidate(tool, start.args);
		const xdev = normalizeHostEvent({ ...event, args: start.args });
		if (xdev.toolName !== undefined && xdev.toolName !== tool && attempted === xdev.toolName) {
			dispatch(xdev.toolName, "xdev", failed);
		} else if (tool.startsWith("jev_") && result !== undefined && (!failed || Object.keys(details ?? {}).length > 0)) {
			dispatch(tool, "direct", failed);
		} else if (tool === "bash") {
			let matchedAttempt = false;
			for (const mounted of mountedJevToolEvents(event)) {
				dispatch(mounted.toolName, "mounted", mounted.isError === true);
				if (attempted === mounted.toolName) matchedAttempt = true;
			}
			if (attempted !== undefined && !matchedAttempt) increment(attempts[failed ? "rejected" : "unverified"], attempted);
		} else if (tool === "eval") {
			// A cell/status event names an operation but does not contain its native dispatch receipt.
			const names = new Set<string>();
			const cells = details?.["cells"];
			if (Array.isArray(cells)) for (const cell of cells) {
				const status = asRecord(cell)?.["statusEvents"];
				if (!Array.isArray(status)) continue;
				for (const entry of status) {
					const name = asRecord(entry)?.["op"];
					if (typeof name === "string" && /^jev_[a-z0-9_]+$/.test(name)) names.add(name);
				}
			}
			const code = start.args?.["code"];
			const name = typeof code === "string" ? /^\s*(?:await\s+)?tool\.(jev_[a-z0-9_]+)\s*\(/.exec(code)?.[1] : undefined;
			if (name !== undefined) names.add(name);
			for (const entry of names) {
				increment(attempts.unverified, entry);
				increment(attempts.evalWithoutReceipt, entry);
			}
		} else if (attempted !== undefined) {
			increment(attempts[failed ? "rejected" : "unverified"], attempted);
		}
	}
	for (const { tool, args } of pending.values()) {
		const attempted = candidate(tool, args);
		if (attempted !== undefined) increment(attempts.unverified, attempted);
	}
	const diagnosticCalls = Object.values(dispatches).reduce((sum, count) => sum + count, 0);
	return {
		counts,
		failures,
		sequence,
		diagnosticCalls,
		diagnosticFailures,
		diagnostics,
		dispatches,
		attempts,
	};
}

function writeJson(path: string, value: unknown, secret?: string): void {
	const replacer = (_key: string, item: unknown) =>
		typeof item === "string" ? redacted(item, secret) : item;
	writeFileSync(path, `${JSON.stringify(value, replacer, 2)}\n`, "utf8");
}

const runIdOf = (arm: Arm, task: TaskSpec, repeat: number): string => `${arm}-${task.id}-r${repeat}`;

async function runOne(task: TaskSpec, arm: Arm, repeat: number, extension: { path: string; digest: string }, options: Options, token: string | undefined, outRoot: string): Promise<RunResult> {
	const runId = runIdOf(arm, task, repeat);
	const runDir = join(outRoot, "runs", runId);
	mkdirSync(runDir, { mode: 0o700 });
	const workspace = mkdtempSync(join(tmpdir(), `jev-wc-${runId}-`));
	const agentDir = join(runDir, "agent");
	mkdirSync(agentDir, { recursive: true });

	const args = [
		"omp",
		"-p",
		"--mode", "json",
		"--no-extensions",
		...(extension.path === "none" ? [] : ["-e", extension.path]),
		"--no-context-files",
		"--no-rules",
		"--no-skills",
		"--no-lsp",
		"--model", options.model,
		"--thinking", options.thinking,
		"--no-title",
		"--auto-approve",
		"--cwd", workspace,
		"--max-time", String(options.maxTime),
		"--no-session",
		task.prompt,
	];
	writeFileSync(join(runDir, "command.txt"), `${args.map(shellQuote).join(" ")}\n`, "utf8");
	writeFileSync(join(runDir, "prompt.txt"), `${task.prompt}\n`, "utf8");

	const started = Date.now();
	const proc = Bun.spawn({
		cmd: args,
		cwd: workspace,
		env: {
			...process.env,
			NO_COLOR: "1",
			...(options.agentDir === undefined ? { PI_CODING_AGENT_DIR: agentDir }
				: options.agentDir === "host" ? {} : { PI_CODING_AGENT_DIR: resolve(options.agentDir) }),
			...(token === undefined ? {} : { DEEPSEEK_API_KEY: token }),
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		proc.kill();
	}, (options.maxTime + WALL_GRACE_SECONDS) * 1_000);
	let stdout = "";
	let stderr = "";
	let exitCode = 0;
	try {
		[stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
	} finally {
		clearTimeout(timer);
	}
	const elapsedMs = Date.now() - started;
	const journal = redacted(stdout, token);
	const parsed = parseEvents(journal);
	const { events } = parsed;
	const delivery = detectDelivery(events);
	const toolCalls = summarizeToolCalls(events);
	const artifacts = join(runDir, "artifacts");
	const archivedDigest = copyArtifacts(workspace, runDir, token) ? artifactDigest(artifacts) : undefined;
	const requirements = archivedDigest === undefined ? [] : await verifyArchivedArtifacts(task, artifacts);
	const testFile = task.id === "slug" || task.id === "ranges" ? `tests/${task.id}.test.ts` : undefined;
	const testRun = archivedDigest !== undefined && testFile !== undefined && existsSync(join(workspace, testFile))
		? runBunTest(artifacts, testFile) : undefined;
	const workspaceFiles = workspacesFiles(workspace);

	const observations = {
		timedOut,
		maxTimeSeconds: options.maxTime,
		exitCode,
		delivered: delivery.delivered,
		deliverableEvidence: archivedDigest === undefined ? "missing-artifacts" : "verified",
		providerErrors: delivery.detail.providerErrors,
	} satisfies Parameters<typeof failureNotesOf>[0];

	writeFileSync(join(runDir, "events.ndjson"), journal, "utf8");
	writeFileSync(join(runDir, "stderr.txt"), redacted(stderr, token), "utf8");
	writeFileSync(join(runDir, "test-output.txt"), redacted(testRun?.output ?? "", token), "utf8");

	const result: RunResult = {
		runId,
		arm,
		task: task.id,
		taskTitle: task.title,
		repeat,
		model: options.model,
		thinking: options.thinking,
		extension: extension.path,
		extensionFingerprint: extension.digest,
		workspace,
		elapsedMs,
		eventCount: events.length,
		eventDigest: sha256(journal),
		observedModels: observedModels(events),
		toolReplay: completeJournal(parsed, events.length) ? "verified" : "partial",
		agentTestRun: agentTestRun(events, task.id),
		artifactDigest: archivedDigest,
		verifierVersion: VERIFIER_VERSION,
		delivery: delivery.detail,
		toolCalls,
		...observations,
		failureNotes: failureNotesOf(observations),
		requirements,
		requirementsMet: requirements.filter(item => item.pass).length,
		requirementsTotal: requirements.length,
		...(testRun === undefined ? {} : { testRun }),
		workspaceFiles,
		stderrExcerpt: redacted(stderr, token).slice(-2_000),
		evidenceDir: runDir,
	};
	writeJson(join(runDir, "result.json"), result, token);
	return result;
}

/* --------------------------------------------------------------- summary */

function summarizeArms(results: RunResult[]) {
	const stats = (runs: RunResult[]) => {
		const perRequirement: Record<string, { pass: number; total: number }> = {};
		for (const run of runs) for (const req of run.requirements) {
			const score = perRequirement[`${run.task}:${req.id}`] ??= { pass: 0, total: 0 };
			score.total++;
			if (req.pass) score.pass++;
		}
		const requirementsMet = runs.reduce((sum, item) => sum + item.requirementsMet, 0);
		const requirementsTotal = runs.reduce((sum, item) => sum + item.requirementsTotal, 0);
		const verified = runs.filter(item => item.toolReplay === "verified");
		const diagnosticCalls = verified.reduce((sum, item) => sum + Number(item.toolCalls["diagnosticCalls"]), 0);
		const attemptTotal = (category: "rejected" | "unverified") => verified.reduce((total, item) => {
			const counts = asRecord(asRecord(item.toolCalls["attempts"])?.[category]) ?? {};
			return total + Object.values(counts).reduce<number>((sum, count) => sum + Number(count), 0);
		}, 0);
		return {
			runs: runs.length,
			delivered: runs.filter(item => item.delivered).length,
			completed: runs.filter(item => item.delivered && !item.timedOut && item.exitCode === 0).length,
			fullyPassing: runs.filter(item => item.deliverableEvidence === "verified" && item.requirementsMet === item.requirementsTotal && item.requirementsTotal > 0).length,
			agentTestsPassed: verified.filter(item => item.agentTestRun === "passed").length,
			successful: verified.filter(item => item.agentTestRun === "passed" && item.delivered && !item.timedOut && item.exitCode === 0 &&
				item.deliverableEvidence === "verified" && item.requirementsMet === item.requirementsTotal && item.requirementsTotal > 0).length,
			requirementsMet,
			requirementsTotal,
			diagnosticCalls,
			diagnosticCallsPerRun: verified.length > 0 ? diagnosticCalls / verified.length : null,
			diagnosticVerifiedRuns: verified.length,
			diagnosticRejectedAttempts: attemptTotal("rejected"),
			diagnosticUnverifiedAttempts: attemptTotal("unverified"),
			meanSeconds: runs.reduce((sum, item) => sum + item.elapsedMs, 0) / runs.length / 1_000,
			providerErrors: runs.reduce((sum, item) => sum + item.providerErrors.length, 0),
			failureNotes: runs.reduce((sum, item) => sum + (item.failureNotes?.length ?? 0), 0),
			perRequirement,
		};
	};
	const baseline = results.filter(run => run.arm === "baseline");
	const candidate = results.filter(run => run.arm === "candidate");
	return {
		...(baseline.length > 0 ? { baseline: stats(baseline) } : {}),
		...(candidate.length > 0 ? { candidate: stats(candidate) } : {}),
	};
}

function summarizeResults(results: RunResult[], meta: Record<string, unknown>): Record<string, unknown> {
	const excluded = new Map<string, string>();
	const slots = new Map<string, RunResult[]>();
	for (const run of results) {
		if (run.deliverableEvidence !== "verified") {
			excluded.set(run.runId, `deliverables: ${run.deliverableEvidence ?? "not verified"}`);
			continue;
		}
		if (!/^[a-f0-9]{64}$/.test(run.extensionFingerprint) || !run.promptDigest || !run.model || !run.thinking ||
			!Number.isFinite(run.maxTimeSeconds) || run.maxTimeSeconds <= 0 ||
			!Number.isInteger(run.repeat) || run.repeat < 1) {
			excluded.set(run.runId, "missing or invalid match metadata");
			continue;
		}
		if (run.toolReplay !== "verified") {
			excluded.set(run.runId, `native event journal: ${run.toolReplay ?? "not verified"}`);
			continue;
		}
		if (run.observedModels?.length !== 1) {
			excluded.set(run.runId, run.observedModels?.length ? "multiple models observed" : "no completed model turn");
			continue;
		}
		const key = JSON.stringify([run.task, run.promptDigest, run.repeat, run.model, run.observedModels[0], run.thinking, run.maxTimeSeconds]);
		const group = slots.get(key) ?? [];
		group.push(run);
		slots.set(key, group);
	}
	const revisionPairs = new Map<string, RunResult[]>();
	for (const group of slots.values()) {
		const baseline = group.find(run => run.arm === "baseline");
		const candidate = group.find(run => run.arm === "candidate");
		if (group.length !== 2 || baseline === undefined || candidate === undefined) {
			for (const run of group) excluded.set(run.runId, "no unique run in the opposite arm with matching task, repeat, model, thinking and time budget");
			continue;
		}
		if (baseline.extensionFingerprint === candidate.extensionFingerprint) {
			for (const run of group) excluded.set(run.runId, "identical extension revisions");
			continue;
		}
		const key = JSON.stringify([baseline.model, baseline.observedModels, baseline.thinking, baseline.maxTimeSeconds,
			baseline.extensionFingerprint, candidate.extensionFingerprint]);
		const included = revisionPairs.get(key) ?? [];
		included.push(baseline, candidate);
		revisionPairs.set(key, included);
	}
	const cohorts = [];
	for (const included of revisionPairs.values()) {
		const byArm = summarizeArms(included);
		const { baseline, candidate } = byArm;
		const baselineRun = included.find(run => run.arm === "baseline");
		const candidateRun = included.find(run => run.arm === "candidate");
		if (baseline === undefined || candidate === undefined || baselineRun === undefined || candidateRun === undefined) continue;
		const { model, thinking, maxTimeSeconds, extensionFingerprint: baselineFingerprint } = baselineRun;
		cohorts.push({
			model, thinking, maxTimeSeconds, baselineFingerprint,
			repeats: [...new Set(included.map(run => run.repeat))].sort((a, b) => a - b),
			observedModel: baselineRun.observedModels?.[0],
			extensions: {
				baseline: { path: baselineRun.extension, digest: baselineFingerprint },
				candidate: { path: candidateRun.extension, digest: candidateRun.extensionFingerprint },
			},
			includedRuns: included.map(run => run.runId),
			comparison: {
				pairs: baseline.runs,
				requirementsMetDelta: candidate.requirementsMet - baseline.requirementsMet,
				requirementsTotalDelta: candidate.requirementsTotal - baseline.requirementsTotal,
				deliveredDelta: candidate.delivered - baseline.delivered,
				meanSecondsDelta: candidate.meanSeconds - baseline.meanSeconds,
				diagnosticCallsDelta: baseline.diagnosticUnverifiedAttempts === 0 && candidate.diagnosticUnverifiedAttempts === 0
					? candidate.diagnosticCalls - baseline.diagnosticCalls : null,
			},
			byArm,
			byTask: Object.fromEntries([...new Set(included.map(run => run.task))].map(task =>
				[task, summarizeArms(included.filter(run => run.task === task))])),
		});
	}
	return {
		...meta,
		...(cohorts.length === 1 ? cohorts[0] : {}),
		cohorts,
		runs: results,
		excludedRuns: Object.fromEntries(excluded),
		observedByArm: summarizeArms(results),
	};
}

async function loadResults(root: string, verifyArtifacts = false): Promise<RunResult[]> {
	const runsDir = join(root, "runs");
	if (!existsSync(runsDir)) return [];
	const results: RunResult[] = [];
	for (const name of readdirSync(runsDir).sort()) {
		const runDir = join(runsDir, name);
		const path = join(runDir, "result.json");
		if (!existsSync(path)) continue;
		const result = JSON.parse(readFileSync(path, "utf8")) as RunResult;
		const journalPath = join(runDir, "events.ndjson");
		if (!existsSync(journalPath)) {
			result.toolReplay = "missing";
		} else {
			const journal = readFileSync(journalPath, "utf8");
			const parsed = parseEvents(journal);
			const complete = completeJournal(parsed, result.eventCount) &&
				(result.eventDigest === undefined || result.eventDigest === sha256(journal));
			result.toolReplay = !complete ? "partial" : result.eventDigest === undefined ? "legacy" : "verified";
			if (complete) {
				result.agentTestRun = agentTestRun(parsed.events, result.task);
				result.toolCalls = summarizeToolCalls(parsed.events);
				result.observedModels = observedModels(parsed.events);
				const delivery = detectDelivery(parsed.events);
				result.delivered = delivery.delivered;
				result.delivery = delivery.detail;
				result.providerErrors = delivery.detail.providerErrors;
			}
		}
		const task = TASKS.find(spec => spec.id === result.task);
		const prompt = join(runDir, "prompt.txt");
		result.promptDigest = existsSync(prompt) ? sha256(readFileSync(prompt)) : undefined;
		const artifacts = join(runDir, "artifacts");
		const archivedDigest = artifactDigest(artifacts);
		if (archivedDigest === undefined || task === undefined) {
			result.deliverableEvidence = "missing-artifacts";
		} else if (verifyArtifacts) {
			result.requirements = await verifyArchivedArtifacts(task, artifacts);
			result.deliverableEvidence = "verified";
			result.artifactDigest = archivedDigest;
			result.verifierVersion = VERIFIER_VERSION;
		} else {
			result.deliverableEvidence = result.verifierVersion === VERIFIER_VERSION && result.artifactDigest === archivedDigest &&
				task.requirements.every((req, i) => result.requirements[i]?.id === req.id &&
					result.requirements[i]?.text === req.text && typeof result.requirements[i]?.pass === "boolean") &&
				result.requirements.length === task.requirements.length ? "verified" : "legacy";
		}
		if (result.toolReplay === "verified" || result.toolReplay === "legacy") result.failureNotes = failureNotesOf(result);
		else result.agentTestRun = "unverified";
		if (result.deliverableEvidence === "verified") {
			result.requirementsMet = result.requirements.filter(item => item.pass).length;
			result.requirementsTotal = result.requirements.length;
		}
		results.push(result);
	}
	return results;
}

async function main(): Promise<void> {
	const options = parseOptions(Bun.argv.slice(2));
	if (options.summarize !== undefined) {
		const results = await loadResults(options.summarize, options.verifyArtifacts);
		if (results.length === 0) fail(`no runs under ${options.summarize}`);
		const summary = summarizeResults(results, {
			mode: "summarize", generatedAt: new Date().toISOString(), source: options.summarize,
		});
		writeJson(join(options.summarize, "summary.json"), summary);
		console.log(JSON.stringify({ byArm: summary.byArm, cohorts: summary.cohorts, observedByArm: summary.observedByArm, excludedRuns: summary.excludedRuns }, null, 2));
		return;
	}
	const arms: Arm[] = options.arm === "both" ? ["baseline", "candidate"] : [options.arm];
	if (arms.includes("baseline") && options.baseline === "") fail("baseline arm needs --baseline");
	if (!existsSync(options.candidate) && arms.includes("candidate")) fail(`candidate checkout not found: ${options.candidate}`);

	const frozenBaseline = options.baseline === "none" ? { path: "none", digest: sha256("omp --no-extensions"), files: [] }
		: options.baseline !== "" && existsSync(options.baseline) ? extensionFingerprint(options.baseline) : undefined;
	if (arms.includes("baseline") && !frozenBaseline) fail(`no checkout at --baseline ${options.baseline}`);
	const baselineExtension = arms.includes("baseline") ? frozenBaseline : undefined;
	const candidateExtension = arms.includes("candidate") ? extensionFingerprint(options.candidate) : undefined;
	if (arms.includes("candidate") && frozenBaseline !== undefined && candidateExtension !== undefined && frozenBaseline.digest === candidateExtension.digest) {
		fail(`candidate extension is identical to the frozen baseline (${candidateExtension.digest}); no new implementation has landed yet`);
	}
	const extensions: Record<string, { path: string; digest: string }> = {};
	if (baselineExtension !== undefined) extensions["baseline"] = baselineExtension;
	if (candidateExtension !== undefined) extensions["candidate"] = candidateExtension;
	const tasks = selectedTasks(options.tasks);
	const runCount = tasks.length * arms.length * options.repeats;
	if (runCount > MAX_RUNS) fail(`--repeats would exceed the ${MAX_RUNS} run limit`);
	const runsDir = join(options.out, "runs");
	const occupied = new Set(existsSync(runsDir) ? readdirSync(runsDir) : []);
	for (const task of tasks) {
		for (let repeat = 1; repeat <= options.repeats; repeat += 1) {
			for (const arm of arms) {
				const id = runIdOf(arm, task, repeat);
				if (occupied.has(id)) fail(`run ${id} already exists or is scheduled twice; use a different --out or task selection`);
				occupied.add(id);
			}
		}
	}
	if (!Bun.which("bwrap")) fail("Linux bubblewrap (bwrap) is required to verify generated code");
	console.log(`${runCount} native runs; wall guard per run: ${options.maxTime + WALL_GRACE_SECONDS}s`);
	const deepseek = options.model.startsWith("deepseek/");
	const token = deepseek ? resolveToken() : undefined;
	const notRun = deepseek && token === undefined;
	mkdirSync(runsDir, { recursive: true, mode: 0o700 });

	const meta = {
		mode: "run",
		generatedAt: new Date().toISOString(),
		model: options.model,
		thinking: options.thinking,
		maxTimeSeconds: options.maxTime,
		repeats: options.repeats,
		arms,
		extensions,
		baseline: options.baseline,
		baselineFingerprint: frozenBaseline?.digest,
		candidate: options.candidate,
		tasks: tasks.map(task => ({ id: task.id, title: task.title, prompt: task.prompt, requirements: task.requirements })),
		protocol: "Same prompt, model, thinking level, wall cap and fresh disposable workspace per run; only -e extension differs.",
		credential: !deepseek ? "OMP provider authentication" : notRun ? "omp token deepseek returned no key" : "omp token deepseek returned a key (not saved)",
		agentDir: options.agentDir ?? "isolated",
		identicalExtensions: frozenBaseline !== undefined && candidateExtension !== undefined && frozenBaseline.digest === candidateExtension.digest,
		notRun: notRun ? "No provider key; no native omp run was attempted." : undefined,
	};
	const launch = mkdtempSync(join(options.out, "launch-"));
	writeJson(join(launch, "manifest.json"), meta);
	for (const name of ["manifest.json", `manifest-${options.arm}.json`]) {
		const path = join(options.out, name);
		if (!existsSync(path)) writeJson(path, meta);
	}
	if (notRun) {
		const path = join(options.out, "summary.json");
		if (!existsSync(path) && readdirSync(runsDir).length === 0) writeJson(path, summarizeResults([], meta));
		console.log(`No provider key; wrote not-run manifest at ${options.out}`);
		return;
	}

	for (const task of tasks) {
		for (let repeat = 1; repeat <= options.repeats; repeat += 1) {
			const order: Arm[] = repeat % 2 === 1 ? arms : [...arms].reverse();
			for (const arm of order) {
				const extension = extensions[arm];
				if (extension === undefined) fail(`no extension registered for arm ${arm}`);
				console.log(`[${arm}] ${task.id} repeat ${repeat} started`);
				const result = await runOne(task, arm, repeat, extension, options, token, options.out);
				writeJson(join(result.evidenceDir, "manifest.json"), meta);
				console.log(`[${arm}] ${task.id} repeat ${repeat}: exit=${result.exitCode} delivered=${result.delivered} requirements=${result.requirementsMet}/${result.requirementsTotal} seconds=${(result.elapsedMs / 1000).toFixed(1)} diagnostics=${Number(result.toolCalls["diagnosticCalls"] ?? 0)}`);
			}
		}
	}
	const summary = summarizeResults(await loadResults(options.out), { mode: meta.mode, generatedAt: meta.generatedAt });
	writeJson(join(options.out, "summary.json"), summary);
	console.log(`\nResults: ${options.out}`);
	console.log(JSON.stringify({ byArm: summary.byArm, cohorts: summary.cohorts, observedByArm: summary.observedByArm, excludedRuns: summary.excludedRuns }, null, 2));
}

if (import.meta.main) await main();
