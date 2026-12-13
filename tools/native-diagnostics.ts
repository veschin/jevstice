#!/usr/bin/env bun
/** JEV-06/08: real OMP RPC, mounted commands and native tool receipts; no live model or judge key. */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { Judge, JudgeOutcome, JudgeQuestion } from "../src/judge.js";

// Host RPC frames are dynamically shaped. Assert the consumer-relevant fields below.
type Frame = Record<string, any>;
type Call = { id: string; name: string; args: Record<string, unknown> };
type Step = readonly Call[] | string | (() => Promise<readonly Call[]>);
interface JudgeInput { state: Frame; questions: readonly JudgeQuestion[] }
const jev = (id: string, name: string, args: object | "--help"): Call => ({
	id, name: "bash", args: { command: `${name} ${args === "--help" ? args : `-j '${JSON.stringify(args).replaceAll("'", "'\\''")}'`}` },
});
const consult = (id: string) => jev(id, "jev_consult", {
	mode: "boolean", question: `${id}: Does the fixture include the exact token?`,
	context: `The exact token for ${id} is present.`, trueMeaning: "The token is present", falseMeaning: "The token is absent",
});
const context = (id: string, sourceId?: string) => jev(id, "jev_context", sourceId ? { action: "result", sourceId } : { action: "list" });
const write = (id: string, content: string): Call => ({ id, name: "write", args: { path: "value.txt", content: `${content}\n` } });
const read = (id: string): Call => ({ id, name: "bash", args: { command: "cat value.txt" } });
const text = (result: Frame) => (result?.content ?? []).map((block: Frame) => block.text ?? "").join("\n");
const log = (path: string, frame: unknown) => appendFileSync(path, `${JSON.stringify(frame)}\n`);

async function until<T>(label: string, find: () => T | undefined | Promise<T | undefined>, timeout = 5000): Promise<T> {
	const end = performance.now() + timeout;
	while (performance.now() < end) {
		const found = await find();
		if (found !== undefined) return found;
		await Bun.sleep(10);
	}
	throw new Error(`Timed out waiting for ${label}`);
}

const src = resolve(import.meta.dir, "../src");

function ompVersion(cwd: string): string {
	const version = Bun.spawnSync(["omp", "--version"], { cwd, env: { PATH: process.env["PATH"], HOME: cwd } });
	assert.equal(version.exitCode, 0, version.stderr.toString());
	return version.stdout.toString().trim();
}

/** Route one synthetic mounted consult through an optional parent-process judge, keeping credentials out of OMP. */
export async function captureNativeConsult(
	out: string, request: string, params: Record<string, unknown>, prior?: string, judge?: Judge,
): Promise<{ state: unknown; questions: readonly JudgeQuestion[]; result: Record<string, unknown>; native: NativeConsultReceipt }> {
	const omp = ompVersion(out);
	// The comparison has one SDK anchor. Automatic turn-end triage is not a consultation.
	const host = start(out, "native-consult", true, omp, judge && (async (state, questions) =>
		questions.length === 1 && questions[0]?.name === "consult" ? judge(state, questions)
			: { ok: false, kind: "unavailable", problem: "Outside the consultation fixture" }));
	let stage = "owner_context";
	try {
		if (prior !== undefined) await host.finish(await host.prompt(prior, "Recorded the prior input."));
		stage = "mounted_dispatch";
		const turn = await host.prompt(request, [jev("help", "jev_consult", "--help")],
			[jev("consult", "jev_consult", params)], "The consultation completed.");
		const { details: result, receipt } = await host.tool("consult", "jev_consult");
		stage = "native_settlement";
		const settled = await host.finish(turn);
		const input = await host.judgeEntry(questions => questions[0]?.name === "consult");
		assert(receipt);
		return { ...input, result, native: { omp, stage: "mounted_result", receipt, sessionSettled: settled.sessionSettled === true } };
	} catch (error) {
		throw new NativeConsultFailure(omp, stage, error);
	} finally {
		await host.close();
	}
}

export interface NativeConsultReceipt {
	omp: string;
	stage: "mounted_result";
	receipt: Record<string, unknown>;
	sessionSettled: boolean;
}

export class NativeConsultFailure extends Error {
	constructor(readonly omp: string, readonly stage: string, cause: unknown) {
		super(`Native consultation failed at ${stage}`, { cause });
	}
}

interface NativeHost {
	frames: Frame[];
	workspace: string;
	prompt(message: string, ...script: Step[]): Promise<string>;
	finish(id: string): Promise<Frame>;
	start(id: string): Promise<Frame>;
	tool(id: string, command?: string): Promise<{ details: Frame; output: string; receipt?: Frame }>;
	judgeEntry(predicate: (questions: readonly JudgeQuestion[]) => boolean): Promise<JudgeInput>;
	hold(id: string): { entered(): Promise<Frame>; release(outcome?: JudgeOutcome): void };
	status(): Promise<string>;
	waitForEntry(predicate: (entry: Frame) => boolean): Promise<Frame>;
	close(): Promise<void>;
}

function start(out: string, name: string, injected: boolean, omp: string, judge?: Judge): NativeHost {
	const dir = join(out, name);
	mkdirSync(dir, { mode: 0o700 });
	const workspace = join(dir, "workspace");
	const home = join(dir, "home");
	const profile = join(home, "agent");
	mkdirSync(workspace, { recursive: true });
	mkdirSync(profile, { recursive: true });
	const frames: Frame[] = [];
	const steps: Step[] = [];
	const held = new Map<string, { promise: Promise<JudgeOutcome | undefined>; resolve: (value: JudgeOutcome | undefined) => void }>();
	const judgeEntries = new Map<string, JudgeInput>();
	let generation = 0;
	let rpcId = 0;
	let serverProblem: Error | undefined;
	// Only the isolated profile and extension receive this route; loopback alone cannot protect a live judge callback.
	const route = `/${crypto.randomUUID()}`;
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: judge === undefined ? 10 : 30, async fetch(request) {
		try {
			const pathname = new URL(request.url).pathname;
			if (!pathname.startsWith(`${route}/`)) return new Response(null, { status: 404 });
			const path = pathname.slice(route.length);
			if (path === "/judge") {
				const input = await request.json() as JudgeInput;
				const { questions } = input;
				const marker = questions[0]?.instructions.split(":", 1)[0];
				const evidence = input.state.submittedEvidence as Frame[] | undefined;
				const verification = evidence?.filter(item => item.kind === "execution").map(item => item.quote as string) ?? [];
				if (questions.some(q => q.name === "requirement_1")) assert(!verification.some(quote => quote.includes("old:A")),
					"A stale verifier must not be sent as current evidence");
				const outcomeId = verification.some(quote => quote.includes("\ncat ./value.txt\n")) ? "outcome-automatic"
					: verification.some(quote => quote.endsWith("\nB\n")) ? "outcome-B"
					: verification.some(quote => quote.endsWith("\nA\n")) ? "outcome-A" : "outcome-without-verification";
				const id = questions[0]?.name === "consult" ? marker!
					: questions.some(q => q.name === "requirement_1") ? outcomeId : "requirements";
				judgeEntries.set(id, input);
				log(join(dir, "judge.jsonl"), { phase: "entered", id, ...input });
				const gate = held.get(id);
				const outcome = judge !== undefined ? await judge(input.state, questions) : (gate === undefined ? undefined : await gate.promise) ?? {
					ok: true,
					answers: questions.map(q => {
						const label = q.name === "requirement_1" ? (verification.length === 0 ? "not_observed" : "observed")
							: q.name.endsWith("_code") ? "not_needed"
							: q.name === "requirement_1_execution" && verification.length === 0 ? "none"
							: Object.keys(q.options ?? {}).find(key => key.startsWith("evidence_") || q.name === "consult");
						if (q.mode === "choice") assert(label && q.options?.[label], `No fixture answer for ${q.name}`);
						return { name: q.name, mode: q.mode, probability: 0.99, label, score: q.mode === "score" ? 0 : undefined, confidence: 0.99 };
					}),
				};
				log(join(dir, "judge.jsonl"), { phase: "returned", id, outcome });
				return Response.json(outcome);
			}
			if (path === "/await-outcome-B") {
				await until("outcome B entered judge", () => judgeEntries.get("outcome-B"));
				return new Response(null, { status: 204 });
			}
			if (path !== "/v1/chat/completions") return new Response(null, { status: 404 });
			const input = await request.json() as Frame;
			const next = steps.shift();
			assert(next !== undefined, "Unexpected native model request (script exhausted)");
			const step = typeof next === "function" ? await next() : next;
			const toolNames = new Set(input.tools?.map((t: Frame) => t.function?.name));
			const toolCalls = typeof step === "string" ? undefined : step.map((call, index) => {
				assert(toolNames.has(call.name), `Host did not advertise ${call.name}`);
				return { index, id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } };
			});
			const id = `fixture-${++generation}`;
			const outcomeMessages = (input.messages ?? []).flatMap((message: Frame) => {
				const content = typeof message.content === "string" ? message.content : text(message);
				return content.includes("Outcome: ") ? [{ role: message.role, content }] : [];
			});
			log(join(dir, "model.jsonl"), { id, step, outcomeMessages });
			const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
				id, object: "chat.completion.chunk", created: 1, model: "script", choices: [{ index: 0, delta, finish_reason }],
			})}\n\n`;
			return new Response(chunk({ role: "assistant", ...(toolCalls ? { tool_calls: toolCalls } : { content: step }) }, null) +
				chunk({}, toolCalls ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		} catch (error) {
			serverProblem = error as Error;
			return new Response(String(error), { status: 400 });
		}
	} });
	const base = `http://127.0.0.1:${server.port}${route}`;
	writeFileSync(join(profile, "models.yml"), `providers:\n  fixture:\n    baseUrl: ${base}/v1\n    api: openai-completions\n    auth: none\n    models:\n      - id: script\n        contextWindow: 64000\n        maxTokens: 4096\n`);
	const extension = injected ? join(dir, "injected-judge.ts") : join(src, "index.ts");
	if (injected) writeFileSync(extension, `import { createJevController } from ${JSON.stringify(join(src, "controller.ts"))};
import { loadJevConfig } from ${JSON.stringify(join(src, "config.ts"))};
import { createContextArchive } from ${JSON.stringify(join(src, "context.ts"))};
export default pi => {
	let waitForOutcome = false;
	pi.on("tool_result", event => {
		if (event.toolCallId === "read-B") waitForOutcome = true;
	});
	// Arm the mounted handler, not a preflight hook: OMP completes a batch's preflight before running either tool.
	const registration = Object.create(pi);
	registration.registerTool = definition => {
		if (definition.name === "jev_context") {
			const execute = definition.execute;
			definition = { ...definition, async execute(...args) {
				if (waitForOutcome) {
					waitForOutcome = false;
					const response = await fetch("${base}/await-outcome-B");
					if (!response.ok) throw new Error("Pending outcome barrier failed");
				}
				return execute(...args);
			} };
		}
		pi.registerTool(definition);
	};
	createJevController({ zod: pi.zod, config: loadJevConfig({ cwd: process.cwd() }), context: createContextArchive(process.cwd()),
		judge: async (state, questions) => (await fetch("${base}/judge", { method: "POST", body: JSON.stringify({ state, questions }) })).json(),
	}).register(registration);
};
`);
	const cmd = ["omp", "--mode", "rpc", "--offline", "--no-extensions", "-e", extension, "--model", "fixture/script",
		"--thinking", "off", "--no-rules", "--no-skills", "--no-context-files", "--no-lsp", "--no-pty", "--auto-approve"];
	const env = { PATH: process.env["PATH"], HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"),
		XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state"), PI_CODING_AGENT_DIR: profile };
	writeFileSync(join(dir, "launch.json"), `${JSON.stringify({ cmd, cwd: workspace, env, omp }, null, 2)}\n`);
	const proc = Bun.spawn(cmd, { cwd: workspace, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	const stderr = new Response(proc.stderr).text();
	const reader = (async () => {
		for await (const line of createInterface({ input: Readable.fromWeb(proc.stdout) })) {
			appendFileSync(join(dir, "omp-events.jsonl"), `${line}\n`);
			const frame = JSON.parse(line) as Frame;
			frames.push(frame);
		}
	})();
	const event = (label: string, predicate: (frame: Frame) => boolean, timeout = 5000) => until(label, () => {
		if (serverProblem) throw serverProblem;
		return frames.find(predicate);
	}, timeout);
	const send = async (type: string, data = {}) => {
		const id = `rpc-${++rpcId}`;
		const frame = { type, id, ...data };
		log(join(dir, "omp-input.jsonl"), frame);
		proc.stdin.write(`${JSON.stringify(frame)}\n`);
		await proc.stdin.flush();
		const response = await event(`${type} response`, frame => frame.type === "response" && frame.id === id);
		assert.equal(response.success, true, JSON.stringify(response));
		return response;
	};
	return {
		frames, workspace,
		async prompt(message: string, ...script: Step[]) {
			steps.push(...script);
			return (await send("prompt", { message })).id as string;
		},
		async finish(id: string) {
			const frame = await event(id, f => f.type === "prompt_result" && f.id === id);
			assert.equal(frame.status, "completed", JSON.stringify(frame));
			assert.equal(steps.length, 0, "The native turn stopped before executing its remaining script");
			return frame;
		},
		start: (id: string) => event(`${id} tool start`, f => f.type === "tool_execution_start" && f.toolCallId === id),
		async tool(id: string, command?: string) {
			const frame = await event(`${id} tool end`, f => f.type === "tool_execution_end" && f.toolCallId === id, judge === undefined ? 5000 : 30_000);
			if (!command) {
				assert.equal(frame.isError, false, JSON.stringify(frame));
				return { details: frame.result.details, output: text(frame.result) };
			}
			assert.equal(frame.toolName, "bash");
			const receipt = frame.result.details?.toolCommands?.find((r: Frame) => r.tool === command && r.mode === "execute");
			assert(receipt, `Missing mounted ${command} dispatch receipt: ${JSON.stringify(frame)}`);
			return { details: receipt.inner as Frame, output: text(frame.result), receipt };
		},
		judgeEntry: predicate => until("matching native judge request", () => [...judgeEntries.values()].find(entry => predicate(entry.questions))),
		hold(id: string) {
			const gate = Promise.withResolvers<JudgeOutcome | undefined>();
			held.set(id, gate);
			return {
				entered: () => until(`${id} judge entry`, () => judgeEntries.get(id)),
				release: (outcome?: JudgeOutcome) => {
					log(join(dir, "judge.jsonl"), { phase: "released", id });
					gate.resolve(outcome);
				},
			};
		},
		waitForEntry: predicate => until("matching native session entry", async () =>
			((await send("get_entries")).data.entries as Frame[]).findLast(predicate)),
		async status() {
			const before = (await send("get_entries")).data.entries as Frame[];
			const lastStatus = before.findLast(entry => entry.type === "custom_message" && entry.customType === "jev.status");
			await send("prompt", { message: "/jev-status" });
			return until("/jev-status card in native entries", async () => {
				const entries = (await send("get_entries")).data.entries as Frame[];
				const card = entries.findLast(entry => entry.type === "custom_message" && entry.customType === "jev.status");
				return card?.id !== lastStatus?.id ? card?.content as string : undefined;
			});
		},
		async close() {
			for (const gate of held.values()) gate.resolve({ ok: false, kind: "unavailable", problem: "Probe teardown" });
			proc.stdin.end();
			const kill = setTimeout(() => proc.kill(), 2000);
			try { await proc.exited; await reader; } finally {
				clearTimeout(kill);
				writeFileSync(join(dir, "omp-stderr.txt"), await stderr);
				await server.stop(true);
			}
		},
	};
}

async function main(): Promise<void> {
	const args = Bun.argv.slice(2);
	if (args.length === 1 && args[0] === "--help") {
		console.log("Usage: bun tools/native-diagnostics.ts [--out NEW_DIRECTORY] (requires omp with mounted tool commands)");
		return;
	}
	assert(args.length === 0 || (args.length === 2 && args[0] === "--out"), "Use --help for usage");
	const out = args[1] === undefined ? mkdtempSync(join(tmpdir(), "jev-native-diagnostics-")) : resolve(args[1]);
	if (args[1] !== undefined) mkdirSync(out, { mode: 0o700 });
	const omp = ompVersion(out);
	const reports: Record<string, unknown> = {};
	const native = async (name: string, injected: boolean, exercise: (host: NativeHost) => Promise<void>, judge?: Judge): Promise<void> => {
		const host = start(out, name, injected, omp, judge);
		try {
			await exercise(host);
		} catch (error) {
			reports[name] = { error: error instanceof Error ? error.stack : String(error) };
			process.exitCode = 1;
		} finally {
			await host.close();
		}
	};
	await native("overlap", true, async host => {
		const gates = { first: host.hold("first"), second: host.hold("second") };
		const stale = host.hold("stale");
		const mutate: Call = { id: "change-bound-revision", name: "bash", args: {
			command: "while ! test -f ../release-write; do sleep 0.02; done; printf 'B\\n' > value.txt", timeout: 5,
		} };
		const turn = await host.prompt("Check the two distinct fixture tokens.",
			[jev("help", "jev_consult", "--help")], [consult("first"), consult("second")],
			[jev("context-help", "jev_context", "--help")],
			async () => Promise.all(["first", "second"].map(async label => {
				const { details } = await host.tool(label, "jev_consult");
				assert.match(details.resultId, /^result-\d+$/);
				return context(`current-${label}`, details.resultId);
			})),
			[context("overlap-list")], [{ ...consult("first"), id: "unchanged-first" }],
			[write("write-A", "A")], [consult("stale"), mutate],
			async () => {
				const { details } = await host.tool("stale", "jev_consult");
				assert.match(details.resultId, /^result-\d+$/);
				return [context("stale-result", details.resultId)];
			}, [{ ...consult("first"), id: "changed-first" }], "Token checks completed.");
		assert.match((await host.tool("help")).output, /jev_consult/);
		await Promise.all([host.start("first"), host.start("second")]);
		// Tool start order does not determine which mounted command acquires the diagnostic lock.
		const entered = (["first", "second"] as const).map(async label => ({ label, input: await gates[label].entered() }));
		const initial = await Promise.race(entered);
		assert(!host.frames.some(f => f.type === "tool_execution_end" && ["first", "second"].includes(f.toolCallId)));
		const judgeOrder: string[] = [];
		const release = ({ label, input }: Awaited<typeof initial>) => {
			assert.match(input.questions[0].instructions, new RegExp(`^${label}:`));
			const probability = label === "first" ? 0.99 : 0.01;
			judgeOrder.push(label);
			gates[label].release({ ok: true, answers: [{ name: "consult", mode: "noul", probability, confidence: probability }] });
		};
		release(initial);
		release(await entered[initial.label === "first" ? 1 : 0]!);
		const replies: Record<string, string> = {};
		const ids: string[] = [];
		for (const label of ["first", "second"]) {
			const { details } = await host.tool(label, "jev_consult");
			const { details: lookup } = await host.tool(`current-${label}`, "jev_context");
			assert.equal(lookup.result.id, details.resultId);
			assert.equal(lookup.result.applicability, "current");
			assert.equal(lookup.result.status, "passed");
			assert.match(lookup.result.input.question, new RegExp(`^${label}:`));
			assert.equal(details.verdict, label === "first" ? "yes" : "no");
			assert.equal(lookup.result.result.details.verdict, details.verdict);
			replies[label] = details.verdict;
			ids.push(details.resultId);
		}
		assert.notEqual(ids[0], ids[1]);
		const { details: list } = await host.tool("overlap-list", "jev_context");
		assert(ids.every(id => list.results.some((result: Frame) => result.id === id && result.applicability === "current")));
		const submitted = await stale.entered();
		assert.equal(readFileSync(join(host.workspace, "value.txt"), "utf8"), "A\n");
		writeFileSync(join(host.workspace, "../release-write"), "");
		await host.tool("change-bound-revision");
		assert.equal(readFileSync(join(host.workspace, "value.txt"), "utf8"), "B\n");
		stale.release();
		const discarded = await host.tool("stale", "jev_consult");
		assert.equal(discarded.details.kind, "stale");
		assert.match(discarded.output, /changed during judgment|stale answer/i);
		assert.notEqual(discarded.details.approved, true);
		const { details: staleLookup } = await host.tool("stale-result", "jev_context");
		assert.equal(staleLookup.result.status, "not_checked");
		assert.equal(staleLookup.result.applicability, "historical");
		const { details: repeated } = await host.tool("unchanged-first", "jev_consult");
		assert.equal(repeated.resultId, ids[0]);
		assert.equal(repeated.replayed, true);
		assert.equal(repeated.verdict, "yes");
		const { details: fresh } = await host.tool("changed-first", "jev_consult");
		assert.notEqual(fresh.resultId, ids[0]);
		const dispatches = readFileSync(join(host.workspace, "../judge.jsonl"), "utf8").trim().split("\n")
			.map(line => JSON.parse(line) as Frame).filter(row => row.phase === "entered" && row.id === "first");
		assert.equal(dispatches.length, 2, "Only the original and changed consultation may dispatch");
		assert.equal(staleLookup.result.revision, submitted.state.workRevision);
		await host.finish(turn);
		reports["overlap"] = { current: ids, replies, overlap: "native_tool_calls", judgeDispatch: "serialized", judgeOrder,
			unchangedConsultationReused: repeated.resultId, freshConsultation: fresh.resultId, firstConsultationDispatches: dispatches.length,
			changedBinding: "native work revision (value.txt A → B)", stale: discarded.details,
			staleRecord: { applicability: staleLookup.result.applicability, revision: staleLookup.result.revision } };
	});
	await native("outcome", true, async host => {
		const request = "Write value.txt and verify that it contains the expected value.";
		const acceptance = (id: string) => jev(id, "jev_acceptance", { aspect: "outcome" });
		const first = host.hold("outcome-A");
		const second = host.hold("outcome-B");
		const automatic = host.hold("outcome-automatic");
		const oldVerification: Call = { id: "launch-A", name: "bash", args: { async: true, timeout: 5,
			command: "value=$(cat value.txt); printf %s \"$value\" > ../observed-A; while ! test -f ../release-A; do sleep 0.02; done; printf 'old:%s\\n' \"$value\"",
		} };
		const observed = join(host.workspace, "../observed-A");
		const turn = await host.prompt(request,
			[jev("requirements-help", "jev_requirements", "--help")],
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[write("write-A", "A")], [read("read-A")], [jev("acceptance-help", "jev_acceptance", "--help")],
			[jev("context-help", "jev_context", "--help")],
			[{ id: "outcome-A", name: "bash", args: { command: `jev_acceptance --json '{"aspect":"outcome"}'` } }],
			[context("current-A")], [oldVerification], [context("pending-A")],
			async () => {
				await until("background verifier read A", () => existsSync(observed) && readFileSync(observed, "utf8") === "A" ? true : undefined);
				return [{ id: "bash-write-B", name: "bash", args: { command: "printf 'B\\n' > value.txt" } }];
			},
			async () => {
				const { details } = await host.tool("outcome-A", "jev_acceptance");
				assert.match(details.resultId, /^result-\d+$/);
				return [context("historical-A", details.resultId)];
			}, [{ id: "wait-A", name: "wait", args: {} }],
			[acceptance("outcome-old-only")], [read("read-B")], [acceptance("outcome-B"), context("pending-outcome-B")], [context("settled-outcome-B")],
			[{ id: "read-B-again", name: "bash", args: { command: "cat ./value.txt" } }], "Verified the current value B.");
		assert.match((await host.tool("read-A")).output, /^A\s*$/);
		await first.entered();
		first.release();
		const { details: current } = await host.tool("outcome-A", "jev_acceptance");
		assert.equal(current.approved, true);
		assert.match(current.resultId, /^result-\d+$/);
		const { details: inventory } = await host.tool("current-A", "jev_context");
		assert.equal(inventory.outcome.resultId, current.resultId);
		const { details: launched } = await host.tool("launch-A");
		assert.equal(launched.async.state, "running");
		const { details: pending } = await host.tool("pending-A", "jev_context");
		assert(pending.pendingEffects.some((effect: Frame) => effect.jobId === launched.async.jobId));
		const { details: historical } = await host.tool("historical-A", "jev_context");
		assert.equal(historical.result.id, current.resultId);
		assert.equal(historical.result.applicability, "historical");
		writeFileSync(join(host.workspace, "../release-A"), "");
		const { output: old } = await host.tool("wait-A");
		assert.match(old, /old:A/);
		const { details: oldOnly } = await host.tool("outcome-old-only", "jev_acceptance");
		assert.equal(oldOnly.approved, false);
		assert(oldOnly.missingEvidence?.includes("execution"),
			"Neither the old write receipt nor A's late verifier can establish B");
		assert.match((await host.tool("read-B")).output, /^B\s*$/);
		const { details: pendingOutcome, output: pendingOutput } = await host.tool("pending-outcome-B", "jev_context");
		assert.equal(pendingOutcome.outcome?.status, "pending");
		assert.match(pendingOutput, /Outcome: Pending\./i);
		const newInput = await second.entered();
		assert(newInput.state.submittedEvidence.some((item: Frame) => item.quote === "Succeeded: bash cat value.txt\ncat value.txt\nB\n"),
			"Expected B in the current numbered observations");
		assert(!JSON.stringify(newInput.state.submittedEvidence).includes("old:A"), "Old A must not be selectable as current evidence");
		assert(!newInput.state.submittedEvidence.some((item: Frame) => item.kind === "code" && item.quote.includes("\nA\n")),
			"A Bash overwrite must retire the original native write receipt");
		second.release();
		const { details: currentB } = await host.tool("outcome-B", "jev_acceptance");
		assert.equal(currentB.approved, true);
		assert(currentB.revision > current.revision);
		const { details: settledOutcome } = await host.tool("settled-outcome-B", "jev_context");
		assert.equal(settledOutcome.outcome?.resultId, currentB.resultId);
		assert.equal(settledOutcome.outcome?.approved, true);
		await automatic.entered();
		const finish = await host.finish(turn);
		const modelFrames = readFileSync(join(host.workspace, "../model.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Frame);
		const modelOutcomes = modelFrames.flatMap(frame => frame.outcomeMessages as Frame[]);
		assert(modelOutcomes.some(message => message.role === "tool" && message.content.includes("Outcome: Pending.")),
			"Pending from mounted context must be delivered to the real model interface");
		assert(modelOutcomes.some(message => message.role !== "tool" && message.content.includes("Outcome: Passed.")
			&& message.content.includes(`Jev result: ${currentB.resultId}`)),
			"The model feedback must carry the same settled outcome as mounted context");
		assert.equal(finish.sessionSettled, true);
		assert.equal(readFileSync(join(host.workspace, "value.txt"), "utf8"), "B\n");
		const pendingStatus = await host.status();
		assert.match(pendingStatus, /Outcome: Pending\./i);
		assert(pendingStatus.includes(`(historical, ${currentB.resultId})`), "A new observation must not present the old settled outcome as current");
		automatic.release({ ok: false, kind: "unavailable", problem: "Fixture judge outage" });
		await host.waitForEntry(entry => entry.type === "custom" && entry.customType === "jev.acceptance" && entry.data?.outcome?.details?.kind === "unavailable");
		const outage = await host.status();
		assert.match(outage, /Outcome: Unavailable/i);
		reports["outcome"] = { current: current.resultId, historical: historical.result.applicability, statusSequence: ["Pending", "Unavailable"],
			mountedContext: { pending: pendingOutcome.outcome, settled: settledOutcome.outcome },
			currentAfterEdit: currentB.resultId, settledBeforeRelease: true, backgroundJob: launched.async.jobId,
			oldVerificationRejected: true, modelSawPendingAndCurrent: true };
	});
	await native("no-key", false, async host => {
		const turn = await host.prompt("Check the fixture token and write value.txt.", [jev("help", "jev_consult", "--help")],
			[consult("no-key")], [{ ...consult("no-key"), id: "repeated-no-key" }],
			[jev("context-help", "jev_context", "--help")], [context("unavailable")], [write("write-D", "D")], "The native write completed.");
		const reply = await host.tool("no-key", "jev_consult");
		assert.equal(reply.details.kind, "unavailable");
		assert.match(reply.output, /key/i);
		const { details: repeated } = await host.tool("repeated-no-key", "jev_consult");
		assert.equal(repeated.resultId, reply.details.resultId);
		assert.equal(repeated.kind, "unavailable");
		assert.equal(repeated.replayed, true);
		const { details } = await host.tool("unavailable", "jev_context");
		assert(details.results.some((row: Frame) => row.id === reply.details.resultId && row.status === "unavailable" && row.applicability === "current"));
		assert.equal((await host.finish(turn)).sessionSettled, true);
		assert.equal(readFileSync(join(host.workspace, "value.txt"), "utf8"), "D\n");
		reports["no-key"] = { unavailable: reply.details.resultId, nativeWriteCompleted: true };
	});
	await native("local-source", true, async host => {
		const path = "value.txt";
		const a = "version=A";
		const b = "version=B-updated";
		writeFileSync(join(host.workspace, path), `${a}\n`);
		const fileRead = (id: string): Call => ({ id, name: "read", args: { path } });
		const fact = (id: string, quote: string) => jev(id, "jev_fact_check", {
			artifact: quote, claims: [{ quote, statement: quote, evidence: [{ source: path, quote }] }],
		});
		const turn = await host.prompt("Fact-check the current version in value.txt.",
			[fileRead("native-read-A")], [fact("fact-A", a)],
			[{ id: "overwrite-source", name: "bash", args: { command: `printf '%s\\n' '${b}' > ${path}` } }],
			[fact("fact-stale", a)], [fileRead("native-read-B")], [fact("fact-B", b)], "The current version is B.");
		const verdict = async (id: string) => (await host.tool(id, "jev_fact_check")).details.claims[0].verdict;
		assert.equal(await verdict("fact-A"), "supported");
		assert.equal(await verdict("fact-stale"), "unverified_excerpt");
		assert.equal(await verdict("fact-B"), "supported");
		await host.finish(turn);
		reports["local-source"] = { oldExcerpt: "unverified_excerpt", freshExcerpt: "supported" };
	}, async (_state, questions) => ({
		ok: true,
		answers: questions.map(q => ({
			name: q.name, mode: q.mode, confidence: 1,
			label: q.name === "coverage" ? "complete" : q.name === "objective" ? "answered"
				: q.name.startsWith("fact_") ? "supported" : "relevant",
		})),
	}));
	await native("failed-verification", true, async host => {
		const request = "Implement the quota check and verify that it passes.";
		const turn = await host.prompt(request,
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[{ id: "failed-command", name: "bash", args: { command: "printf 'quota verification failed\\n'; false" } }],
			[jev("outcome", "jev_acceptance", { aspect: "outcome" })], "The command failed; the outcome is inconclusive.");
		assert.equal((await host.tool("requirements", "jev_requirements")).details.approved, true);
		const { details, output } = await host.tool("outcome", "jev_acceptance");
		assert.equal(details.approved, false);
		assert.deepEqual(details.defects, []);
		assert.equal(details.requirements[0].label, "observed");
		assert.equal(details.requirements[0].status, "unresolved");
		assert.equal(details.requirements[0].candidateExecution.status, "unconfirmed");
		assert.match(output, /Inspect the existing evidence_1/iu);
		assert.equal((await host.finish(turn)).sessionSettled, true);
		const status = await host.status();
		assert.match(status, /Outcome: Inconclusive\./iu);
		assert(status.includes(`Jev result: ${details.resultId}`));
		const dispatches = readFileSync(join(host.workspace, "../judge.jsonl"), "utf8").trim().split("\n")
			.map(line => JSON.parse(line) as Frame).filter(row => row.phase === "entered" && row.id === "outcome-without-verification");
		assert.equal(dispatches.length, 1, "Completion must not repeat the same inconclusive judgment");
		reports["failed-verification"] = { resultId: details.resultId, falseConfirmation: false, confirmedDefect: false, next: details.requirements[0].next };
	});
	for (const failed of [true, false]) await native(failed ? "unconfirmed-citation" : "unconfirmed-successful-citation", true, async host => {
		const request = "Implement pagination with a five-result limit.";
		const turn = await host.prompt(request,
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[write("implementation", "const pageCap = readCap();")],
			[{ id: "command", name: "bash", args: { command: failed ? "printf 'expected: 5; actual: 6\\n'; false" : "printf 'pagination returned rows\\n'" } }],
			[jev("outcome", "jev_acceptance", { aspect: "outcome" })], "The execution citation is unconfirmed.");
		assert.equal((await host.tool("requirements", "jev_requirements")).details.approved, true);
		const { details, output } = await host.tool("outcome", "jev_acceptance");
		assert.deepEqual(details.defects, []);
		assert.deepEqual(details.missing, []);
		assert.deepEqual(details.unresolved, [request]);
		assert.equal(details.requirements[0].candidateExecution.confidence, 0.56);
		const next = `Inspect the existing ${details.requirements[0].candidateExecution.id}`;
		assert.equal(details.requirements[0].localFailure !== undefined, failed);
		assert.match(output, /Next: Inspect the existing evidence_\d+/u);
		assert.match(output, /citation confidence 0\.56 below 0\.60/iu);
		assert.equal((await host.finish(turn)).sessionSettled, true);
		const status = await host.status();
		assert.match(status, /Outcome: Inconclusive\./iu);
		assert(status.includes(`Jev result: ${details.resultId}`));
		assert(status.includes(next));
		const frames = readFileSync(join(host.workspace, "../model.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Frame);
		assert(frames.some(frame => frame.outcomeMessages.some((message: Frame) =>
			message.content.includes(`Jev result: ${details.resultId}`) && message.content.includes("citation confidence") &&
			message.content.includes(next))));
		reports[failed ? "unconfirmed-citation" : "unconfirmed-successful-citation"] = {
			resultId: details.resultId, falseDefect: false, citation: 0.56, modelSawCurrent: true, next: details.requirements[0].next,
		};
	}, async (material, questions) => {
		const evidence = (material as Frame).submittedEvidence as Frame[] | undefined;
		return { ok: true, answers: questions.map(q => ({
			name: q.name, mode: q.mode, probability: 0.99,
			confidence: q.name.endsWith("_execution") ? 0.56 : 0.99,
			label: q.name === "requirement_1" ? "deviates"
				: evidence?.find(item => q.name.endsWith(`_${item.kind}`))?.id,
		})) };
	});
	await native("exit-status-only", true, async host => {
		const request = "Implement pagination with a five-result limit.";
		const turn = await host.prompt(request,
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[{ id: "silent-failure", name: "bash", args: { command: "false" } }],
			[jev("outcome", "jev_acceptance", { aspect: "outcome" })], "Only a failed invocation was observed.");
		assert.equal((await host.tool("requirements", "jev_requirements")).details.approved, true);
		const { details, output } = await host.tool("outcome", "jev_acceptance");
		const receipt = host.frames.find(frame => frame.type === "tool_execution_end" && frame.toolCallId === "silent-failure");
		assert.equal(receipt?.isError, true);
		assert.match(text(receipt?.result), /\[exit code 1\]/u);
		assert.deepEqual(details.defects, []);
		assert.deepEqual(details.unresolved, [request]);
		assert.equal(details.requirements[0].label, "deviates");
		assert.equal(details.requirements[0].candidateExecution.status, "unconfirmed");
		assert.equal(details.requirements[0].localFailure.id, "evidence_1");
		assert.match(output, /only an exit status/iu);
		assert.match(output, /Next: Inspect the existing evidence_1/iu);
		assert.equal((await host.finish(turn)).sessionSettled, true);
		const status = await host.status();
		assert.match(status, /Outcome: Inconclusive\./iu);
		assert(status.includes(`Jev result: ${details.resultId}`));
		reports["exit-status-only"] = { resultId: details.resultId, falseDefect: false, next: details.requirements[0].next };
	}, async (_material, questions) => ({
		ok: true,
		answers: questions.map(q => ({
			name: q.name, mode: q.mode, probability: 0.99, confidence: 0.99,
			label: q.name === "requirement_1" ? "deviates"
				: q.name.endsWith("_execution") ? "evidence_1" : q.name.endsWith("_code") ? "not_needed" : undefined,
		})),
	}));
	await native("outage-reuse", true, async host => {
		const request = "Implement the report and verify its current output.";
		const outcome = (id: string) => jev(id, "jev_acceptance", { aspect: "outcome" });
		const bash = (id: string, command: string): Call => ({ id, name: "bash", args: { command } });
		const turn = await host.prompt(request,
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[bash("check-A", "printf 'A\\n'")], [outcome("outage")], [outcome("unchanged")],
			[bash("check-B", "printf 'B\\n'")], [outcome("fresh")], async () => {
				const { details } = await host.tool("outage", "jev_acceptance");
				return [context("old-outage", details.resultId)];
			}, "The new observation was checked.");
		assert.equal((await host.tool("requirements", "jev_requirements")).details.approved, true);
		const { details: unavailable } = await host.tool("outage", "jev_acceptance");
		const { details: unchanged } = await host.tool("unchanged", "jev_acceptance");
		const { details: fresh } = await host.tool("fresh", "jev_acceptance");
		assert.equal((await host.finish(turn)).sessionSettled, true);
		assert.equal(unavailable.kind, "unavailable");
		assert.equal(unchanged.resultId, unavailable.resultId);
		assert.equal(unchanged.replayed, true);
		assert.equal(fresh.approved, true);
		assert.notEqual(fresh.resultId, unavailable.resultId);
		const status = await host.status();
		assert(status.includes(`Jev result: ${fresh.resultId}`));
		const { details: history } = await host.tool("old-outage", "jev_context");
		assert.equal(history.result.id, unavailable.resultId);
		assert.equal(history.result.status, "unavailable");
		assert.equal(history.result.applicability, "historical");
		const dispatches = readFileSync(join(host.workspace, "../judge.jsonl"), "utf8").trim().split("\n")
			.map(line => JSON.parse(line) as Frame).filter(row => row.phase === "entered" && (row.id === "outcome-A" || row.id === "outcome-B"));
		assert.deepEqual(dispatches.map(row => row.id), ["outcome-A", "outcome-B"]);
		reports["outage-reuse"] = { unchangedDispatches: 0, freshDispatches: 1, unavailable: unavailable.resultId, current: fresh.resultId };
	}, async (material, questions) => {
		const evidence = (material as Frame).submittedEvidence as Frame[] | undefined;
		const current = evidence?.find(item => item.kind === "execution" && item.quote.endsWith("\nB\n"));
		if (!current && evidence?.some(item => item.quote.endsWith("\nA\n"))) {
			return { ok: false, kind: "unavailable", problem: "Fixture judge outage" };
		}
		return { ok: true, answers: questions.map(q => ({
			name: q.name, mode: q.mode, probability: 0.99, confidence: 0.99,
			label: q.name === "requirement_1" ? "observed"
				: q.name.endsWith("_execution") ? current?.id
				: q.name.endsWith("_code") ? "not_needed" : undefined,
		})) };
	});
	for (const planCase of ["plan-freshness", "component-only-integration", "independent-integration"]) await native(planCase, true, async host => {
		const stalePlan = planCase === "plan-freshness";
		const request = "Implement the report and verify its current output.";
		const plan = "local://report-plan.md";
		const section = "## Report\nRun the report and verify the output is ready.";
		const savePlan = (id: string, content: string): Call => ({ id, name: "write", args: { path: plan, content } });
		const evidence = [{ kind: "user", quote: request }];
		const review = (id: string, args: Frame) => jev(id, "jev_plan_review", { ...args, evidence });
		const sharedPrefix = planCase === "independent-integration" ? `true '${"same-".repeat(45)}'; ` : "";
		const turn = await host.prompt(request,
			[jev("requirements", "jev_requirements", { items: [{ text: request, source: request }] })],
			[savePlan("write-plan-A", `${section}\n`)],
			[review("outline", { phase: "outline", steps: [{ id: "report", summary: "Verify the report output.", requirement: request }] })],
			[review("detail", { phase: "detail", plan, topic: { id: "report", section, paths: ["report.ts"], requirement: request } })],
			[review("finalize", { phase: "finalize", plan })],
			...(stalePlan ? [
				[savePlan("write-plan-B", `${section}\nChanged: accept unverified output.\n`)],
				[{ id: "verify", name: "bash", args: { command: "printf 'ready\\n'" } }],
			] : [
				[{ id: "component", name: "bash", args: { command: `${sharedPrefix}printf 'component:4\\n'` } }],
				[{ id: "failed-check", name: "bash", args: { command: planCase === "independent-integration"
					? "printf 'lint cache unavailable\\n'; false" : "printf 'batch:6; expected 4\\n'; false" } }],
				...(planCase === "independent-integration" ? [[{ id: "joint-pass", name: "bash", args: { command: `${sharedPrefix}printf 'batch:4; expected 4\\n'` } }]] : []),
			]),
			[jev("outcome", "jev_acceptance", { aspect: "outcome" })], async () => {
				const { details } = await host.tool("outcome", "jev_acceptance");
				return [context("plan-result", details.resultId)];
			}, planCase === "independent-integration" ? "The independent joint check passed." : "The observations did not establish the integrated result.");
		const finalized = await host.tool("finalize", "jev_plan_review");
		assert.equal(finalized.details.planDigest, Bun.CryptoHasher.hash("sha256", `${section}\n`, "hex"), finalized.output);
		const { details, output } = await host.tool("outcome", "jev_acceptance");
		const { details: lookup } = await host.tool("plan-result", "jev_context");
		assert.equal((await host.finish(turn)).sessionSettled, true);
		const status = await host.status();
		const dispatches = readFileSync(join(host.workspace, "../judge.jsonl"), "utf8").trim().split("\n")
			.map(line => JSON.parse(line) as Frame).filter(row => row.phase === "entered" &&
				(row.state?.check === "plan_task" || row.state?.check === "integrated_review"));
		if (stalePlan) {
			assert.equal(details.kind, "stale");
			assert.match(output, /plan artifact is missing or changed/iu);
			assert.match(output, /Next: inspect the current plan artifact/iu);
			assert.equal(lookup.result.applicability, "historical");
			assert.match(status, /Outcome: Not checked\./iu);
			assert.equal(dispatches.length, 0);
			reports["plan-freshness"] = { resultId: details.resultId, stalePlanDispatches: 0, sessionSettled: true };
		} else if (planCase === "component-only-integration") {
			assert.equal(details.overall.status, "inconclusive");
			assert.equal(details.overall.label, "observed");
			assert.equal(details.overall.candidateBasis.status, "unconfirmed");
			assert.equal(details.overall.candidateBasis.id, details.tasks[0].basis[0].id);
			assert.match(details.overall.localFailure.quote, /batch:6; expected 4/u);
			assert.match(output, /reused task evidence/iu);
			assert(status.includes(details.overall.next) && status.includes(`Jev result: ${details.resultId}`));
			assert.equal(lookup.result.applicability, "current");
			assert.deepEqual(dispatches.map(row => row.state.check), ["plan_task", "integrated_review"]);
			reports["component-only-integration"] = { resultId: details.resultId, falseConfirmation: false, next: details.overall.next };
		} else {
			assert.equal(details.overall.status, "approved");
			assert.notEqual(details.overall.basis.id, details.tasks[0].basis[0].id);
			assert.match(details.overall.basis.quote, /batch:4; expected 4/u);
			assert.equal(lookup.result.applicability, "current");
			assert.deepEqual(dispatches.map(row => row.state.check), ["plan_task", "integrated_review"]);
			const integrated = dispatches.at(-1)!;
			const componentId = details.tasks[0].basis[0].id;
			const integratedId = details.overall.basis.id;
			const quotes = (integrated.state.submittedEvidence as Frame[]).filter(item => item.id === componentId || item.id === integratedId);
			assert.equal(new Set(quotes.map(item => item.quote.split("\n", 1)[0])).size, 1, "The native command headings must collide");
			const options = (integrated.questions as JudgeQuestion[]).find(q => q.name === "integration_basis")?.options;
			assert.match(options?.[componentId] ?? "", /component:4/u);
			assert.match(options?.[integratedId] ?? "", /batch:4; expected 4/u);
			reports["independent-integration"] = { resultId: details.resultId, passed: true };
		}
	}, async (material, questions) => {
		const evidence = (material as Frame).submittedEvidence as Frame[] | undefined;
		const component = evidence?.find(item => item.kind === "execution" && item.quote.endsWith("\ncomponent:4\n"));
		const integration = planCase === "independent-integration"
			? evidence?.find(item => item.kind === "execution" && item.quote.endsWith("\nbatch:4; expected 4\n"))
			: component;
		return { ok: true, answers: questions.map(q => ({
			name: q.name, mode: q.mode, probability: 0.99, confidence: 0.99,
			label: q.name === "detail" ? "ready" : q.name === "task_definition" ? "checkable"
				: q.name === "task_review" || q.name === "integration" ? "observed"
				: q.name === "task_basis" ? component?.id : q.name === "integration_basis" ? integration?.id
				: q.name.startsWith("failure_evidence_") ? "unrelated"
				: q.mode === "choice" ? "none" : undefined,
		})) };
	});

	const summary = { pass: process.exitCode !== 1, omp, evidence: out, ...reports };
	writeFileSync(join(out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
	console.log(JSON.stringify(summary, null, 2));
}

if (import.meta.main) await main();
