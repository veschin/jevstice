/**
 * Shared test seams: a fake judge, a fake schema builder, a fake omp host and the artifacts a plan
 * review reads. Nothing here touches the network.
 */
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { Judge, JudgeAnswer, JudgeFailureKind, JudgeQuestion } from "../src/judge.js";
import type { PiApi, PiToolDefinition, SchemaBuilder, SchemaLike } from "../src/controller.js";
import { asRecord, type JevConfig } from "../src/types.js";

/** Shipped diagnostic preferences; no test needs to disable an execution gate. */
export function boundaryConfig(): JevConfig {
	return DEFAULT_CONFIG;
}

interface JudgeCall {
	state: unknown;
	questions: readonly JudgeQuestion[];
}

/** One typed fake answer: a choice label, a score, a yes probability and its confidence. */
export interface FakeAnswer {
	label?: string;
	probability?: number;
	score?: number;
	confidence?: number;
}

interface FakeJudge {
	judge: Judge;
	calls: JudgeCall[];
}

/** One fake answer, given directly or derived from the question the activity submitted. */
export type FakeAnswerSource = FakeAnswer | ((question: JudgeQuestion) => FakeAnswer | undefined);

/**
 * Clean answers for the built-in anti-slop style checks: every protocol_<fragment>_<check>
 * question is answered explicitly rather than through a catch-all in answeringJudge.
 */
export function cleanProtocolAnswers(fragments = 1, checks = 4): Record<string, FakeAnswerSource> {
	const answers: Record<string, FakeAnswerSource> = {};
	for (let fragment = 1; fragment <= fragments; fragment += 1) {
		for (let check = 1; check <= checks; check += 1) {
			answers[`protocol_${fragment}_${check}`] = { probability: 0.05 };
		}
	}
	return answers;
}

/** A judge that answers the named questions from a table; an unlisted question fails the outcome. */
export function answeringJudge(table: Record<string, FakeAnswerSource>): FakeJudge {
	const calls: JudgeCall[] = [];
	const judge: Judge = async (state, questions) => {
		calls.push({ state, questions });
		const answers: JudgeAnswer[] = [];
		for (const question of questions) {
			const source = table[question.name];
			// The external-deliverable classifier is new; old tables stay internal unless a test
			// supplies it explicitly.
			const spec =
				(typeof source === "function" ? source(question) : source) ??
				(question.name === "external_deliverable" ? { probability: 0 } : undefined);
			if (spec === undefined) return { ok: false, kind: "unusable", problem: `no fake answer for '${question.name}'` };
			const confidence = spec.confidence ?? 0.95;
			if (question.mode === "choice") {
				const label = spec.label;
				if (label === undefined || question.options?.[label] === undefined) {
					return { ok: false, kind: "unusable", problem: `fake label '${label ?? "(none)"}' was not offered for '${question.name}'` };
				}
				answers.push({ name: question.name, mode: "choice", label, confidence });
				continue;
			}
			if (question.mode === "score") {
				answers.push({ name: question.name, mode: "score", score: spec.score ?? spec.probability ?? 0, confidence });
				continue;
			}
			answers.push({ name: question.name, mode: "noul", probability: spec.probability ?? 0, confidence });
		}
		return { ok: true, answers };
	};
	return { judge, calls };
}

/** A judge that always fails, for the fail-closed paths. */
export function failingJudge(problem: string, kind: JudgeFailureKind = "unavailable"): Judge {
	return async () => ({ ok: false, problem, kind });
}

/** The schema builder the host injects; it only has to build, never validate. */
export function fakeZod(): SchemaBuilder {
	const node = (): SchemaLike => ({ optional: () => node() });
	return {
		object: () => node(),
		array: () => node(),
		string: () => node(),
		number: () => node(),
		unknown: () => node(),
		enum: () => node(),
	};
}

interface EmittedMessage {
	customType: string;
	content: string;
	deliverAs?: string;
	display?: boolean;
	triggerTurn?: boolean;
	details?: unknown;
}

export interface FakePi {
	api: PiApi;
	tools: Map<string, PiToolDefinition>;
	commands: Map<string, (args: string, ctx: unknown) => void>;
	messages: EmittedMessage[];
	/** The tool names the host currently exposes, as `getActiveTools` reports them. */
	activeTools: string[];
	/** Run every handler registered for an event and collect the returned results. */
	emit(event: string, payload: unknown, ctx: unknown): Promise<unknown[]>;
	/** Run one registered tool the way the host does, with an injected context. */
	callTool(name: string, params: unknown, ctx: unknown): Promise<unknown>;
	/** Run one registered owner command. */
	callCommand(name: string, args: string, ctx: unknown): void;
}

export function fakePi(): FakePi {
	const tools = new Map<string, PiToolDefinition>();
	const commands = new Map<string, (args: string, ctx: unknown) => void>();
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const messages: EmittedMessage[] = [];
	const activeTools: string[] = [];
	const api: PiApi = {
		on(event, handler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool(tool) {
			tools.set(tool.name, tool);
			activeTools.push(tool.name);
		},
		registerCommand(name, options) {
			commands.set(name, options.handler);
		},
		sendMessage(payload, options) {
			const record = asRecord(payload) ?? {};
			messages.push({
				customType: typeof record["customType"] === "string" ? record["customType"] : "",
				content: typeof record["content"] === "string" ? record["content"] : "",
				deliverAs: options?.deliverAs,
				display: typeof record["display"] === "boolean" ? record["display"] : undefined,
				triggerTurn: options?.triggerTurn,
				details: record["details"],
			});
		},
		logger: { warn: () => {} },
		getActiveTools() {
			return [...activeTools];
		},
		setActiveTools(names) {
			activeTools.splice(0, activeTools.length, ...names);
			return Promise.resolve();
		},
	};
	return {
		api,
		tools,
		commands,
		messages,
		activeTools,
		async emit(event, payload, ctx) {
			const results: unknown[] = [];
			for (const handler of handlers.get(event) ?? []) results.push(await handler(payload, ctx));
			return results;
		},
		async callTool(name, params, ctx) {
			const tool = tools.get(name);
			if (tool === undefined) throw new Error(`tool '${name}' is not registered`);
			return tool.execute("call-1", params, undefined, undefined, ctx);
		},
		callCommand(name, args, ctx) {
			const handler = commands.get(name);
			if (handler === undefined) throw new Error(`command '${name}' is not registered`);
			handler(args, ctx);
		},
	};
}

/** The text of a tool result. */
export function toolText(result: unknown): string {
	const content = asRecord(result)?.["content"];
	if (!Array.isArray(content)) return "";
	const first = asRecord(content[0]);
	const text = first?.["text"];
	return typeof text === "string" ? text : "";
}

/** Whether a tool result was flagged as an error. */
export function toolFailed(result: unknown): boolean {
	return asRecord(result)?.["isError"] === true;
}

/** The details object of a tool result. */
export function toolDetails(result: unknown): Record<string, unknown> {
	return asRecord(asRecord(result)?.["details"]) ?? {};
}

/** A host context with a session id and an artifact root. */
export function fakeCtx(options: { artifactsDir?: string | null; sessionId?: string; setStatus?: (key: string, text: string | undefined) => void; agent?: { kind: "main" | "sub"; id: string; name: string } } = {}): unknown {
	return {
		ui: { notify: () => {}, setStatus: options.setStatus },
		sessionManager: {
			getArtifactsDir: () => options.artifactsDir ?? null,
			getSessionId: () => options.sessionId ?? "session-1",
		},
		agent: options.agent ?? { kind: "main", id: "Main", name: "main" },
	};
}

/**
 * A host context whose session can be switched the way the host switches it: `newSession` mints a
 * fresh session id and a fresh artifact root, and the plan approval copies the artifacts over only
 * after the switch has been emitted.
 */
export interface SwitchableHost {
	ctx: unknown;
	switchTo(next: { artifactsDir?: string | null; sessionId?: string }): void;
}

export function switchableCtx(options: { artifactsDir?: string | null; sessionId?: string } = {}): SwitchableHost {
	let artifactsDir = options.artifactsDir ?? null;
	let sessionId = options.sessionId ?? "session-1";
	const ctx = {
		ui: { notify: () => {} },
		sessionManager: {
			getArtifactsDir: () => artifactsDir,
			getSessionId: () => sessionId,
		},
	};
	return {
		ctx,
		switchTo(next) {
			if (next.artifactsDir !== undefined) artifactsDir = next.artifactsDir;
			if (next.sessionId !== undefined) sessionId = next.sessionId;
		},
	};
}

/** Create a session artifact root and write the given `local://` files into it. */
export async function fakeArtifacts(files: Record<string, string>): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "jev-artifacts-"));
	await mkdir(join(dir, "local"), { recursive: true });
	for (const [name, content] of Object.entries(files)) {
		await writeFile(join(dir, "local", name), content, "utf8");
	}
	return dir;
}

export function toolCallEvent(toolName: string, input: unknown): unknown {
	return { type: "tool_call", toolCallId: `call-${toolName}`, toolName, input };
}

export function toolResultEvent(toolName: string, input: unknown, text: string, isError = false): unknown {
	return {
		type: "tool_result",
		toolCallId: `call-${toolName}`,
		toolName,
		input,
		content: [{ type: "text", text }],
		isError,
	};
}

export function stopEvent(): unknown {
	return { type: "session_stop", messages: [], turn_id: 1, session_id: "session-1", stop_hook_active: false };
}

/** The first returned gate result that blocks, or undefined when no handler blocked. */
export function blockReason(results: readonly unknown[]): string | undefined {
	for (const result of results) {
		const record = asRecord(result);
		if (record?.["block"] === true) {
			const reason = record["reason"];
			return typeof reason === "string" ? reason : "";
		}
	}
	return undefined;
}

/** The stop result that carries a decision, or undefined when the session was allowed to settle. */
export function stopDecision(results: readonly unknown[]): string | undefined {
	for (const result of results) {
		const record = asRecord(result);
		if (record?.["decision"] === "block") return typeof record["reason"] === "string" ? record["reason"] : "";
	}
	return undefined;
}

/** Poll until `check` passes or the budget runs out; used for the fire-and-forget course check. */
export async function until(check: () => boolean, ms = 500): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (check()) return true;
		await Bun.sleep(5);
	}
	return check();
}
