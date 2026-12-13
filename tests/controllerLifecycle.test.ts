import { describe, expect, spyOn, test } from "bun:test";
import { createJevController } from "../src/controller.js";
import { answeringJudge, boundaryConfig, fakeArtifacts, fakeCtx, fakePi, fakeZod, stopEvent, toolDetails, toolResultEvent, until, type FakePi } from "./helpers.js";
import type { Judge } from "../src/judge.js";
import { asRecord } from "../src/types.js";

const harness = () => {
	const pi = fakePi();
	createJevController({ judge: answeringJudge({}).judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	return { pi, ctx: fakeCtx() };
};
const launch = (jobId: string) => ({
	type: "tool_result", toolName: "bash", toolCallId: `call-${jobId}`,
	input: { command: "generate-report" }, content: [{ type: "text", text: "Started in background" }],
	isError: false, details: { async: { jobId, type: "bash", state: "running" } },
});
const completed = (jobId: string, type = "bash") => ({
	role: "custom", customType: "async-result", timestamp: Date.now() + 100,
	content: [{ type: "text", text: "The generated report was written" }],
	details: { jobs: [{ jobId, type, status: "completed" }] },
});
const inspect = async (pi: FakePi, ctx: unknown) => toolDetails(await pi.callTool("jev_context", { action: "list" }, ctx));

test("issue readback can use a verified host spill but not a clipped result", async () => {
	const { pi } = harness();
	const target = { platform: "github", host: "github.example.test", destination: "team/project" };
	const title = "Export drops the final row";
	const body = "A".repeat(1200);
	const url = "https://github.example.test/team/project/issues/42";
	const complete = JSON.stringify({ html_url: url, number: 42, title, body });
	const ctx = fakeCtx({ artifactsDir: await fakeArtifacts({ "1.log": complete }) });
	const source = "gh api --hostname github.example.test repos/team/project/issues/42";
	const check = async (artifactId: string) => {
		const event = toolResultEvent("bash", { command: source }, complete.slice(0, 768)) as Record<string, unknown>;
		await pi.emit("tool_result", { ...event, details: { meta: { limits: { columnTruncated: { artifactId } } } } }, ctx);
		return toolDetails(await pi.callTool("jev_issue", { phase: "verify", target, title, body, readback: { source } }, ctx));
	};
	await pi.emit("before_agent_start", { reason: "prompt", prompt: "Inspect the tracker issue." }, ctx);
	expect(await check("0")).toMatchObject({ status: "unverified" });
	expect(await check("1")).toMatchObject({ status: "filed", url });
});

test.each(["recovered", "missing", "superseded", "independent"])("a mutating Bash receipt supersedes acceptance before spill I/O (%s)", async mode => {
	const pi = fakePi();
	const directory = await fakeArtifacts({ "1.log": `${"x".repeat(900)}\nReport changed and verified` });
	const observations: string[] = [];
	let replacement: Promise<unknown> | undefined;
	const command = "printf new > report.txt; cat report.txt";
	const ctx = {
		sessionManager: {
			getSessionId: () => "spill-race",
			getArtifactsDir: () => {
				pi.callCommand("jev-status", "", ctx);
				observations.push(pi.messages.at(-1)?.content ?? "");
				if (mode === "superseded" || mode === "independent") {
					const concurrent = mode === "superseded" ? command : "cat other.txt";
					replacement = pi.emit("tool_result", toolResultEvent("bash", { command: concurrent }, "Newer verification"), ctx);
				}
				return directory;
			},
		},
	};
	const judge = answeringJudge({
		coverage: { probability: 0.95 }, item_1: { probability: 0.95 }, requirement_1: { label: "observed" },
		requirement_1_execution: question => ({ label: question.options?.["evidence_2"] === undefined ? "evidence_1" : "evidence_2" }),
		requirement_1_code: { label: "not_needed" },
	});
	createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	const request = "Verify the report after updating it.";
	const outcome = () => pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
	await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
	expect(toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx))["approved"]).toBe(true);
	await pi.emit("tool_result", toolResultEvent("bash", { command: "cat report.txt" }, "Original value"), ctx);
	expect(await outcome()).toMatchObject({ approved: true });
	await pi.emit("tool_result", {
		...asRecord(toolResultEvent("bash", { command }, "x".repeat(768))),
		details: { meta: { limits: { columnTruncated: { artifactId: mode === "missing" ? "0" : "1" } } } },
	}, ctx);
	await replacement;
	expect(observations).toEqual([expect.stringContaining("Outcome: Not checked.")]);
	const expected = mode === "missing" ? "[host output incomplete]"
		: mode === "superseded" ? "Newer verification" : "Report changed and verified";
	expect(await outcome()).toMatchObject({
		approved: true, requirements: [{ execution: { quote: expect.stringContaining(expected) } }],
	});
});

test.each(["failed batch", "path alias"])("outcome does not cite stale code after a %s", async mode => {
	const pi = fakePi();
	const ctx = fakeCtx();
	const judge = answeringJudge({
		coverage: { probability: 0.95 }, item_1: { probability: 0.95 }, requirement_1: { label: "observed" },
		requirement_1_execution: { label: "not_needed" }, requirement_1_code: { label: "evidence_1" },
	});
	createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	const request = "Verify the current report sources.";
	await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
	expect(toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx))["approved"]).toBe(true);
	const record = (path: string, content: string) => pi.emit("tool_result", toolResultEvent("write", { path, content }, "Wrote file"), ctx);
	await record("report.ts", "export const total = 31;");
	await record("labels.ts", 'export const label = "report";');
	if (mode === "failed batch") {
		await pi.emit("tool_result", toolResultEvent("edit", { input: "*** Begin Patch\n[report.ts#1234]\nPUT 1.=1:\n+export const total = 32;\n[notes.ts#5678]\nREM\n*** End Patch" },
			"Updated report.ts; could not remove notes.ts", true), ctx);
	} else {
		await record("./report.ts", "export const total = 32;");
	}
	const details = toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx));
	const saved = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: details["resultId"] }, ctx));
	const observations = asRecord(asRecord(saved["result"])?.["input"])?.["observations"];
	expect(observations).toEqual(mode === "failed batch"
		? [expect.objectContaining({ quote: expect.stringContaining('label = "report"') })]
		: [expect.objectContaining({ quote: expect.stringContaining('label = "report"') }),
			expect.objectContaining({ quote: expect.stringContaining("total = 32;") })]);
});

test("issue acceptance follows the vetted requirement and requires a run after the last edit", async () => {
	const pi = fakePi();
	const ctx = fakeCtx();
	let coverageSettled = true;
	const judge: Judge = async (_, questions) => ({
		ok: true, answers: questions.map(question => ({ name: question.name, mode: "choice", label: "supported",
			confidence: question.name === "coverage" && !coverageSettled ? 0.3 : 1 })),
	});
	createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	const target = { platform: "github", host: "github.example.test", destination: "team/project" };
	const title = "Reimport creates a duplicate";
	const expected = "A repeated import must leave one stored record.";
	const hypothesis = "The cache caused both writes.";
	const body = `${expected}\n${hypothesis}`;
	const url = "https://github.example.test/team/project/issues/42";
	const source = "gh api --hostname github.example.test repos/team/project/issues/42";
	const command = "bun test imports.test.ts";
	await pi.emit("before_agent_start", { reason: "prompt", prompt: "Inspect and fix the import issue." }, ctx);
	const readIssue = (text: string) => pi.emit("tool_result", toolResultEvent("bash", { command: source },
		`${JSON.stringify({ html_url: url, number: 42, title, body: text })}\n`), ctx);
	await readIssue(body);
	await pi.emit("tool_result", toolResultEvent("read", { path: "contract.md" }, expected), ctx);
	await pi.emit("tool_result", toolResultEvent("read", { path: "control.log" }, "Duplicate reproduced with the cache disabled."), ctx);
	const act = (phase: string, payload: Record<string, unknown> = {}) =>
		pi.callTool("jev_issue", { phase, target, title, body, readback: { source }, ...payload }, ctx).then(toolDetails);
	expect(await act("verify", { readback: { source, quote: JSON.stringify({ html_url: url, number: 42, title, body }) } }))
		.toMatchObject({ status: "filed", url });
	const segments = [
		{ kind: "expected", quote: expected, disposition: "accept", basis: "The repository contract specifies this behavior.",
			evidence: [{ source: "contract.md", quote: expected }] },
		{ kind: "hypothesis", quote: hypothesis, disposition: "disagree", basis: "The control reproduces without the cache.",
			evidence: [{ source: "control.log", quote: "Duplicate reproduced with the cache disabled." }] },
	];
	const review = await act("understand", { segments });
	expect(review).toMatchObject({ status: "understood", obligations: [{ id: "segment-1", outcome: expected }] });
	const steps = [{ segment: "segment-1", change: "Keep an existing record on reimport.", command,
		expected: "The test reports exactly one stored record after two imports.", rejects: "The test would see a duplicate record." }];
	const development = await act("develop", { priorResult: review["resultId"], steps });
	expect(development).toMatchObject({ status: "development_ready" });
	expect(await act("develop", { priorResult: review["resultId"], steps: [{ ...steps[0], segment: "segment-2" }] }))
		.not.toMatchObject({ status: "development_ready" });
	const accept = () => act("accept", { priorResult: development["resultId"] });
	const edit = (content: string) => pi.emit("tool_result", toolResultEvent("write", { path: "imports.ts", content }, "Wrote imports.ts"), ctx);
	const testRun = () => pi.emit("tool_result", toolResultEvent("bash", { command }, "1 pass, 0 fail; after two imports stored exactly one record"), ctx);
	await edit("const keep = true;");
	expect(await accept()).toMatchObject({ status: "not_accepted" });
	await testRun();
	const accepted = await accept();
	expect(accepted).toMatchObject({ status: "accepted", checks: [{ segment: "segment-1", verdict: "supported" }] });
	const record = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: accepted["resultId"] }, ctx));
	expect(record["result"]).toMatchObject({ applicability: "current", prior: [development["resultId"]] });
	const revisedDevelopment = await act("develop", { priorResult: review["resultId"], steps });
	const acceptRevision = () => act("accept", { priorResult: revisedDevelopment["resultId"] });
	expect(await acceptRevision()).toMatchObject({ status: "not_accepted", missing: [command] });
	await testRun();
	expect(await acceptRevision()).toMatchObject({ status: "accepted" });
	await edit("const keep = false;");
	expect(await accept()).toMatchObject({ status: "not_accepted" });
	const historical = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: accepted["resultId"] }, ctx));
	expect(historical["result"]).toMatchObject({ applicability: "historical" });
	await testRun();
	const changedBody = `${body}\nThis issue now covers a different version.`;
	await readIssue(changedBody);
	expect(await act("accept", { body: changedBody, priorResult: development["resultId"] })).not.toMatchObject({ status: "accepted" });
	coverageSettled = false;
	const partial = await act("understand", { body: changedBody, segments });
	expect(partial).toMatchObject({ status: "partially_understood", coverage: "unclear", open: ["issue coverage"] });
	const partialDevelopment = await act("develop", { body: changedBody, priorResult: partial["resultId"], steps });
	expect(partialDevelopment).toMatchObject({ status: "development_ready", open: ["issue coverage"] });
	await testRun();
	expect(await act("accept", { body: changedBody, priorResult: partialDevelopment["resultId"] }))
		.toMatchObject({ status: "not_accepted", open: ["issue coverage"], missing: [] });
});

describe("ordinary background effects", () => {
	test("a background launch invalidates previous work evidence before its unknown effect finishes", async () => {
		const { pi, ctx } = harness();
		await pi.emit("tool_result", launch("bg-report"), ctx);
		const state = await inspect(pi, ctx);
		expect(state["revision"]).toBe(1);
		expect(state["pendingEffects"]).toEqual([{ jobId: "bg-report", tool: "bash" }]);
	});

	test("acceptance cannot forget an active job after ten minutes or discard its late write", async () => {
		const { pi, ctx } = harness();
		await pi.emit("tool_result", launch("slow-report"), ctx);
		const later = Date.now() + 601_000;
		const clock = spyOn(Date, "now").mockReturnValue(later);
		try {
			const attempt = await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx);
			expect(toolDetails(attempt)["prerequisite"]).toBe(true);
			expect((await inspect(pi, ctx))["pendingEffects"]).toEqual([{ jobId: "slow-report", tool: "bash" }]);
			await pi.emit("context", { messages: [completed("slow-report")] }, ctx);
			expect(await inspect(pi, ctx)).toMatchObject({ revision: 2, pendingEffects: [] });
		} finally {
			clock.mockRestore();
		}
	});

	test("only a matching terminal job settles the original effect and advances evidence once", async () => {
		const { pi, ctx } = harness();
		await pi.emit("tool_result", launch("bg-report"), ctx);
		await pi.emit("context", { messages: [completed("other"), completed("bg-report", "eval")] }, ctx);
		expect((await inspect(pi, ctx))["revision"]).toBe(1);
		const delivery = { messages: [completed("bg-report")] };
		await pi.emit("context", delivery, ctx);
		const settled = await inspect(pi, ctx);
		expect(settled["revision"]).toBe(2);
		expect(settled["pendingEffects"]).toEqual([]);
		await pi.emit("context", delivery, ctx);
		expect((await inspect(pi, ctx))["revision"]).toBe(2);
		expect(settled["diagnostics"]).toMatchObject({ work: { not_checked: 1, passed: 0 } });
	});

	test("the native wait receipt and later delivery cannot count the same effect twice", async () => {
		const { pi, ctx } = harness();
		await pi.emit("tool_result", launch("bg-report"), ctx);
		await pi.emit("tool_result", {
			toolName: "wait", toolCallId: "wait-1", input: {}, content: [], isError: false,
			details: { op: "wait", jobs: [{ id: "bg-report", type: "bash", status: "completed", resultText: "Report written" }] },
		}, ctx);
		expect((await inspect(pi, ctx))["revision"]).toBe(2);
		await pi.emit("context", { messages: [completed("bg-report")] }, ctx);
		expect((await inspect(pi, ctx))["revision"]).toBe(2);
	});

	test.each(["background", "synchronous"])("a late %s mutation from the previous request invalidates verification for the new request", async mode => {
		const pi = fakePi();
		const ctx = fakeCtx();
		const judge = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: { label: "evidence_1" }, requirement_1_code: { label: "not_needed" },
		});
		createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const register = async (prompt: string) => {
			await pi.emit("before_agent_start", { reason: "prompt", prompt }, ctx);
			expect(toolDetails(await pi.callTool("jev_requirements", { items: [{ text: prompt, source: prompt }] }, ctx))["approved"]).toBe(true);
		};
		const acceptance = () => pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
		const observed = () => pi.emit("tool_result", toolResultEvent("bash", { command: "cat report.txt" }, "total=5"), ctx);
		await register("Implement headline counts.");
		const background = launch("old-writer");
		await pi.emit("tool_call", { ...background, type: "tool_call" }, ctx);
		expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
		await register("Implement daily totals.");
		await pi.emit("tool_result", toolResultEvent("write", { path: "report.txt", content: "total=5" }, "Wrote report.txt"), ctx);
		await observed();
		if (mode === "background") {
			await pi.emit("tool_result", background, ctx);
			expect(await acceptance()).toMatchObject({ prerequisite: true });
			await pi.emit("context", { messages: [completed("old-writer")] }, ctx);
		} else {
			await pi.emit("tool_result", { ...background, details: {}, content: [{ type: "text", text: "Old report written" }] }, ctx);
		}
		expect(await acceptance()).toMatchObject({ missingEvidence: ["execution", "code"] });
		expect((await inspect(pi, ctx))["pendingEffects"]).toEqual([]);
		await observed();
		expect(await acceptance()).toMatchObject({ approved: true });
	});
});

test("re-observing the same request while two checks are queued does not stale either", async () => {
	const pi = fakePi();
	const ctx = fakeCtx();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const answers = answeringJudge({ consult: { probability: 0.98 } });
	const judge: Judge = async (material, questions) => {
		started.resolve();
		await release.promise;
		return answers.judge(material, questions);
	};
	createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	const prompt = { reason: "prompt", prompt: "Implement report totals." };
	await pi.emit("before_agent_start", prompt, ctx);
	const consult = (question: string) => pi.callTool("jev_consult", {
		mode: "boolean", question, context: "The reports use fixed example data.",
		trueMeaning: "Use the current layout.", falseMeaning: "Use a different layout.",
	}, ctx).then(toolDetails);
	const first = consult("Does the first report use the input?");
	await started.promise;
	const second = consult("Does the second report use the input?");
	await pi.emit("before_agent_start", prompt, ctx);
	release.resolve();
	const checked = await Promise.all([first, second]);
	expect(checked[0]).toMatchObject({ verdict: "yes", confidence: 0.98 });
	expect(checked[1]).toMatchObject({ verdict: "yes", confidence: 0.98 });
	expect(answers.calls).toHaveLength(2);
	const inventory = await inspect(pi, ctx);
	expect(inventory["results"]).toEqual(expect.arrayContaining(checked.map(result =>
		expect.objectContaining({ id: result["resultId"], applicability: "current" }))));
});

describe("lean ordinary workflow", () => {
	test("a quiet read keeps a stable systemPrompt without the full development manual", async () => {
		const { pi, ctx } = harness();
		const [quiet] = await pi.emit("before_agent_start", {
			reason: "prompt", prompt: "Read the existing report", systemPrompt: ["host policy"],
		}, ctx);
		const [judged] = await pi.emit("before_agent_start", {
			reason: "prompt", prompt: "Implement the report", systemPrompt: ["host policy"],
		}, ctx);
		expect(quiet).toEqual(judged);
		const prompt = (quiet as { systemPrompt: string[] }).systemPrompt.join("\n");
		expect(prompt).toContain("host policy");
		expect(prompt).not.toContain("jev_plan_review");
	});

	test("requirements can start a task without a separate triage call", async () => {
		const pi = fakePi();
		const judge = answeringJudge({ coverage: { probability: 0.95 }, item_1: { probability: 0.95 } });
		createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const ctx = fakeCtx();
		const request = "Implement a coverage report exported as `coverage`.";
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request, systemPrompt: [] }, ctx);
		const result = await pi.callTool("jev_requirements", { items: [{ text: request, source: "coverage report" }] }, ctx);
		expect(toolDetails(result)["approved"]).toBe(true);
		expect(judge.calls.map(call => call.questions.map(question => question.name))).toEqual([["coverage", "item_1"]]);
	});

	test.each(["context", "wait"])("work settled via %s while checks are off does not enter their ledgers", async delivery => {
		const { pi, ctx } = harness();
		pi.callCommand("jev", "off", ctx);
		await pi.emit("tool_result", launch("off-job"), ctx);
		if (delivery === "context") {
			await pi.emit("context", { messages: [completed("off-job")] }, ctx);
		} else {
			await pi.emit("tool_result", {
				toolName: "wait", input: {}, isError: false,
				details: { op: "wait", jobs: [{ id: "off-job", type: "bash", status: "completed", resultText: "Report written" }] },
			}, ctx);
		}
		pi.callCommand("jev", "on", ctx);
		const state = await inspect(pi, ctx);
		expect(state["revision"]).toBe(0);
		expect(state["pendingEffects"]).toEqual([]);
		expect(state["diagnostics"]).toMatchObject({ work: { not_checked: 0 } });
	});

	test("late native receipts from an earlier diagnostic mode do not enter the new ledger", async () => {
		const { pi, ctx } = harness();
		const before = { ...launch("before-off"), input: { command: "cat result.txt" } };
		await pi.emit("tool_call", { ...before, type: "tool_call" }, ctx);
		pi.callCommand("jev", "off", ctx);
		const during = { ...launch("while-off"), input: { command: "cat result.txt" } };
		await pi.emit("tool_call", { ...during, type: "tool_call" }, ctx);
		pi.callCommand("jev", "on", ctx);
		await pi.emit("tool_result", before, ctx);
		await pi.emit("tool_result", during, ctx);
		expect(await inspect(pi, ctx)).toMatchObject({ revision: 0, pendingEffects: [] });
	});

	test.each(["pending at switch", "launch receipt after switch", "terminal receipt after switch"])(
		"a mutating command with %s can invalidate new observations without carrying over old diagnostics",
		async timing => {
			const pi = fakePi();
			const ctx = fakeCtx();
			const judge = answeringJudge({
				coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
				requirement_1: { label: "observed" },
				requirement_1_execution: { label: "evidence_1" }, requirement_1_code: { label: "not_needed" },
			});
			createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
			const old = launch("old-mutation");
			await pi.emit("tool_call", { ...old, type: "tool_call" }, ctx);
			if (timing === "pending at switch") await pi.emit("tool_result", old, ctx);
			pi.callCommand("jev", "off", ctx);
			pi.callCommand("jev", "on", ctx);
			const request = "Verify the current report.";
			await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
			expect(toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx))["approved"]).toBe(true);
			const workBefore = structuredClone(asRecord((await inspect(pi, ctx))["diagnostics"])?.["work"]);
			const report = (text: string) => pi.emit("tool_result", toolResultEvent("bash", { command: "cat report.txt" }, text), ctx);
			const outcome = () => pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
			await report("Before the old mutation");
			if (timing === "terminal receipt after switch") {
				expect(await outcome()).toMatchObject({ approved: true });
				await pi.emit("tool_result", { ...old, details: {}, content: [{ type: "text", text: "Old job overwrote report" }] }, ctx);
			} else {
				if (timing === "launch receipt after switch") await pi.emit("tool_result", old, ctx);
				expect(await outcome()).toMatchObject({ prerequisite: true });
				await pi.emit("context", { messages: [completed("old-mutation")] }, ctx);
			}
			expect(await outcome()).toMatchObject({ missingEvidence: ["execution", "code"] });
			expect((await inspect(pi, ctx))["pendingEffects"]).toEqual([]);
			expect(asRecord((await inspect(pi, ctx))["diagnostics"])?.["work"]).toEqual(workBefore);
			await report("After the old mutation");
			expect(await outcome()).toMatchObject({
				approved: true, requirements: [{ execution: { quote: expect.stringContaining("After the old mutation") } }],
			});
		},
	);

	test("registering the same request does not invalidate a running verification", async () => {
		const pi = fakePi();
		const judge = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: { label: "evidence_1" }, requirement_1_code: { label: "not_needed" },
		});
		createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const ctx = fakeCtx();
		const request = "Verify that the generated report contains its headline.";
		const run = { ...launch("before-requirements"), input: { command: "cat report.txt" } };
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		await pi.emit("tool_call", { ...run, type: "tool_call" }, ctx);
		await pi.emit("tool_result", run, ctx);
		expect(toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx))["approved"]).toBe(true);
		await pi.emit("context", { messages: [{ ...completed("before-requirements"), content: "Headline: summary" }] }, ctx);
		expect(toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx))).toMatchObject({
			approved: true, requirements: [{ execution: { quote: expect.stringContaining("Headline: summary") } }],
		});
	});

	test("only a terminal verification supplies ordinary outcome evidence, and replay spends no new judge call", async () => {
		const pi = fakePi();
		const judge = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: question => ({ label: question.options?.["evidence_2"] === undefined ? "none" : "evidence_2" }),
			requirement_1_code: { label: "evidence_1" },
		});
		createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const ctx = fakeCtx();
		const request = "Implement the coverage dashboard";
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request, systemPrompt: [] }, ctx);
		await pi.callTool("jev_requirements", { request, items: [{ text: request, source: request }] }, ctx);
		const source = (count: number) => `export const coverage = /* ${"x".repeat(2000)} */ ${count} /* ${"x".repeat(1000)} */;`;
		await pi.emit("tool_result", toolResultEvent("write", { path: "coverage.ts", content: source(100) }, "Wrote coverage.ts"), ctx);
		await pi.emit("tool_result", { ...launch("verify"), input: { command: "bun test coverage.test.ts" } }, ctx);
		const pending = toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx));
		expect(pending["prerequisite"]).toBeDefined();
		await pi.emit("tool_result", toolResultEvent("write", { path: "coverage.ts", content: source(80) }, "Wrote coverage.ts"), ctx);
		await pi.emit("context", { messages: [{ ...completed("verify"), content: "2 pass, 0 fail on the original code" }] }, ctx);
		const staleVerification = toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx));
		expect(staleVerification).toMatchObject({ approved: false, missing: [request] });
		const racing = { ...launch("racing"), input: { command: "cat coverage.ts" } };
		await pi.emit("tool_call", { ...racing, type: "tool_call" }, ctx);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "printf replacement > coverage.ts" }, ""), ctx);
		await pi.emit("tool_result", racing, ctx);
		await pi.emit("context", { messages: [{ ...completed("racing"), content: "output from before the shell write" }] }, ctx);
		expect(toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx))).toMatchObject({ approved: false, missing: [request] });
		expect((await inspect(pi, ctx))["pendingEffects"]).toEqual([]);
		await pi.emit("tool_result", { ...launch("verify-current"), input: { command: "bun test coverage.test.ts" } }, ctx);
		expect(judge.calls).toHaveLength(3);
		await pi.emit("context", { messages: [{ ...completed("verify-current"), content: "2 pass, 0 fail" }] }, ctx);
		const result = toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx));
		expect(result).toMatchObject({ approved: true, requirements: [{
			status: "met", code: { quote: expect.stringContaining("export const coverage =") },
			execution: { quote: expect.stringContaining("2 pass, 0 fail") },
		}] });
		expect(toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx))).toMatchObject({ replayed: true, approved: true });
		await pi.emit("session_stop", stopEvent(), ctx);
		expect(judge.calls).toHaveLength(4);
		await pi.emit("tool_result", toolResultEvent("write", { path: "coverage.ts", content: source(0) }, "Wrote coverage.ts"), ctx);
		const changed = toolDetails(await pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx));
		expect(changed).toMatchObject({ approved: false, missing: [request] });
		expect(judge.calls).toHaveLength(5);
	});

	test("an actively judged outcome is visible as pending only for its own revision", async () => {
		const pi = fakePi();
		const ctx = fakeCtx();
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const answers = answeringJudge({ coverage: { probability: 0.95 }, item_1: { probability: 0.95 } });
		const judge: Judge = async (material, questions) => {
			if (questions.some(question => question.name === "requirement_1")) {
				started.resolve();
				await release.promise;
			}
			return answers.judge(material, questions);
		};
		createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const request = "Implement and verify the report count.";
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx);
		await pi.emit("tool_result", toolResultEvent("write", { path: "report.ts", content: "export const count = 1;" }, "Wrote report.ts"), ctx);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "bun test report.test.ts" }, "1 pass, 0 fail"), ctx);
		const before = structuredClone((await inspect(pi, ctx))["diagnostics"]);
		const outcome = pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
		await started.promise;
		try {
			expect(await inspect(pi, ctx)).toMatchObject({ outcome: { status: "pending" }, diagnostics: before });
			await pi.emit("input", { source: "rpc", text: "/jev-status" }, ctx);
			pi.callCommand("jev-status", "", ctx);
			expect(pi.messages.at(-1)?.content).toContain("Outcome: Pending.");
			const provider = await pi.emit("context", { messages: [] }, ctx);
			expect(provider).toEqual([{ messages: [
				expect.objectContaining({ customType: "jev.feedback", display: false, content: expect.stringContaining("Outcome: Pending.") }),
			] }]);
			await pi.emit("tool_result", toolResultEvent("write", { path: "report.ts", content: "export const count = 2;" }, "Changed report.ts"), ctx);
			expect((await inspect(pi, ctx))["outcome"]).toBeUndefined();
			pi.callCommand("jev-status", "", ctx);
			expect(pi.messages.at(-1)?.content).toContain("Outcome: Not checked.");
		} finally {
			release.resolve();
		}
		const stale = await outcome;
		const id = stale["resultId"];
		expect(stale["kind"]).toBe("stale");
		expect(typeof id).toBe("string");
		const history = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: id }, ctx));
		expect(history).toMatchObject({ result: {
			status: "not_checked", applicability: "historical",
			input: { observations: expect.arrayContaining([expect.objectContaining({ quote: expect.stringContaining("count = 1;") })]) },
		} });
	});

	test.each(["manual", "automatic", "shared"])("a read-only background launch supersedes an in-flight %s outcome", async mode => {
		const pi = fakePi();
		const ctx = fakeCtx();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const answers = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: { label: "evidence_1" }, requirement_1_code: { label: "not_needed" },
		});
		const judge: Judge = async (material, questions) => {
			if (questions.some(question => question.name === "requirement_1")) {
				entered.resolve();
				await release.promise;
			}
			return answers.judge(material, questions);
		};
		createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const request = "Verify report contents.";
		const acceptance = () => pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		const requirements = toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx));
		expect(requirements["approved"]).toBe(true);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "cat report.txt" }, "Report ready"), ctx);
		let manual = mode === "manual" ? acceptance() : undefined;
		try {
			if (manual === undefined) expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
			await entered.promise;
			if (mode === "shared") manual = acceptance();
			expect((await inspect(pi, ctx))["outcome"]).toEqual({ status: "pending" });
			await pi.emit("tool_result", { ...launch("new-read"), input: { command: "cat report.txt" } }, ctx);
		} finally {
			release.resolve();
		}
		if (manual !== undefined) {
			const stale = await manual;
			expect(stale).toMatchObject({ kind: "stale" });
			if (mode === "shared") {
				const id = /^result-(\d+)$/u.exec(String(stale["resultId"]))?.[1];
				const previous = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: `result-${Number(id) - 1}` }, ctx));
				expect(previous["result"]).toMatchObject({ id: requirements["resultId"], tool: "jev_requirements" });
				expect(answers.calls).toHaveLength(2);
			}
		}
		const records = async () => (await inspect(pi, ctx))["results"] as Array<{ tool: string; applicability: string; status: string }>;
		let recorded = false;
		expect(await until(() => {
			void records().then(rows => { recorded = rows.some(row => row.tool === "jev_acceptance/outcome"); });
			return recorded;
		}, 200)).toBe(true);
		expect(await records()).toEqual(expect.arrayContaining([
			expect.objectContaining({ tool: "jev_acceptance/outcome", applicability: "historical", status: "not_checked" }),
		]));
		expect((await inspect(pi, ctx))["outcome"]).toBeUndefined();
		expect(await acceptance()).toMatchObject({ prerequisite: true });
		await pi.emit("context", { messages: [{ ...completed("new-read"), content: "Report ready" }] }, ctx);
		expect(await acceptance()).toMatchObject({ approved: true });
	});

	test("unchanged outcome reuses an outage; new verification can supersede it", async () => {
		const pi = fakePi();
		const ctx = fakeCtx();
		const request = "Implement and verify the report count.";
		const answers = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: { label: "evidence_2" }, requirement_1_code: { label: "evidence_1" },
		});
		let offline = true;
		const retryEntered = Promise.withResolvers<void>();
		const releaseRetry = Promise.withResolvers<void>();
		const judge: Judge = async (state, questions) => {
			if (questions.some(question => question.name === "requirement_1")) {
				if (offline) return { ok: false, kind: "unavailable", problem: "offline" };
				retryEntered.resolve();
				await releaseRetry.promise;
			}
			return answers.judge(state, questions);
		};
		createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		const requirement = toolDetails(await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx));
		await pi.emit("tool_result", toolResultEvent("write", { path: "report.ts", content: "export const count = 1;" }, "Wrote report.ts"), ctx);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "bun test report.test.ts" }, "1 pass, 0 fail"), ctx);
		const outcome = () => pi.callTool("jev_acceptance", { aspect: "outcome" }, ctx).then(toolDetails);
		const unavailable = await outcome();
		const firstId = unavailable["resultId"];
		expect(unavailable["kind"]).toBe("unavailable");
		expect(typeof firstId).toBe("string");
		offline = false;
		expect(await outcome()).toMatchObject({ kind: "unavailable", resultId: firstId, replayed: true });
		await pi.emit("tool_result", toolResultEvent("bash", { command: "bun test report.test.ts" }, "2 pass, 0 fail"), ctx);
		const retry = outcome();
		await retryEntered.promise;
		try {
			expect(await inspect(pi, ctx)).toMatchObject({
				outcome: { status: "pending" },
				results: expect.arrayContaining([expect.objectContaining({ id: firstId, applicability: "historical" })]),
			});
			pi.callCommand("jev-status", "", ctx);
			expect(pi.messages.at(-1)?.content).toContain("Outcome: Pending.");
			const [provider] = await pi.emit("context", { messages: [] }, ctx);
			expect(provider).toMatchObject({ messages: [expect.objectContaining({ content: expect.stringContaining("Outcome: Pending.") })] });
		} finally {
			releaseRetry.resolve();
		}
		const passed = await retry;
		expect(passed).toMatchObject({ approved: true });
		expect((await outcome())["resultId"]).toBe(passed["resultId"]);
		const history = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: firstId }, ctx));
		expect(history["result"]).toMatchObject({
			status: "unavailable", applicability: "historical", prior: [requirement["resultId"]],
			input: { observations: [expect.objectContaining({ kind: "code" }), expect.objectContaining({ kind: "execution" })] },
			result: { details: { kind: "unavailable" } },
		});
	});

	test("automatic outcome does not repeat an outage on unchanged evidence", async () => {
		const pi = fakePi();
		const ctx = fakeCtx();
		const replies: string[] = [];
		pi.api.appendEntry = (type, entry) => {
			if (type === "jev.acceptance") replies.push(String(asRecord(asRecord(asRecord(entry)?.["outcome"])?.["details"])?.["kind"] ?? "passed"));
		};
		let offline = true;
		const answers = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "observed" },
			requirement_1_execution: { label: "evidence_1" }, requirement_1_code: { label: "not_needed" },
		});
		const judge: Judge = (state, questions) => offline && questions.some(question => question.name === "requirement_1")
			? Promise.resolve({ ok: false, kind: "unavailable", problem: "offline" }) : answers.judge(state, questions);
		createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const request = "Verify the current report count.";
		await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		await pi.callTool("jev_requirements", { request, items: [{ text: request, source: request }] }, ctx);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "cat report.txt" }, "1"), ctx);
		expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
		expect(await until(() => replies.length === 1, 200)).toBe(true);
		offline = false;
		expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
		expect((await inspect(pi, ctx))["outcome"]).toMatchObject({ kind: "unavailable" });
		expect(replies).toEqual(["unavailable"]);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "cat ./report.txt" }, "1"), ctx);
		expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
		expect(await until(() => replies.length === 2, 200)).toBe(true);
		expect(replies).toEqual(["unavailable", "passed"]);
	});

	test("automatic completion does not publish a status strip, notice or transcript message", async () => {
		const { pi } = harness();
		const status = new Map<string, string>();
		const notices: string[] = [];
		const ctx = { hasUI: true, isIdle: () => false, ui: {
			setStatus: (key: string, text: string) => status.set(key, text),
			notify: (text: string) => notices.push(text),
		} };
		await pi.emit("before_agent_start", { reason: "prompt", prompt: "Implement headline counts" }, ctx);
		await pi.emit("session_stop", stopEvent(), ctx);
		await pi.emit("session_stop", stopEvent(), ctx);
		expect([...status]).toEqual([]);
		expect(notices).toEqual([]);
		expect(pi.messages).toEqual([]);
	});

	test("background outcome feedback enters a natural provider step but does not follow a new objective", async () => {
		const pi = fakePi();
		const judge = answeringJudge({
			coverage: { probability: 0.95 }, item_1: { probability: 0.95 },
			requirement_1: { label: "deviates" },
			requirement_1_execution: { label: "evidence_2" }, requirement_1_code: { label: "evidence_1" },
		});
		createJevController({ judge: judge.judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
		const status = new Map<string, string>();
		const ctx = fakeCtx({ setStatus: (key, text) => { if (text !== undefined) status.set(key, text); } });
		let reported = false;
		pi.api.appendEntry = type => { if (type === "jev.acceptance") reported = true; };
		const start = (prompt: string) => pi.emit("before_agent_start", { reason: "prompt", prompt, systemPrompt: [] }, ctx);
		const request = "Implement headline counts";
		await start(request);
		await pi.callTool("jev_requirements", { request, items: [{ text: request, source: request }] }, ctx);
		await pi.emit("tool_result", toolResultEvent("write", { path: "headlines.ts", content: "export const headlines = 0;" }, "Wrote headlines.ts"), ctx);
		await pi.emit("tool_result", toolResultEvent("bash", { command: "bun test headlines.test.ts" }, "Expected 1, received 0", true), ctx);
		expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
		expect(await until(() => reported, 200)).toBe(true);
		expect([...status]).toEqual([]);
		expect(await pi.emit("context", { messages: [] }, ctx)).toEqual([{ messages: [
			expect.objectContaining({ customType: "jev.feedback", display: false, content: expect.stringContaining(request) }),
		] }]);
		expect(pi.messages).toEqual([]);
		pi.callCommand("jev-status", "", ctx);
		expect(pi.messages[0]?.content).toContain("Outcome: Findings");
		await pi.emit("tool_result", toolResultEvent("bash", { command: "cat headlines.txt" }, "1"), ctx);
		expect(await pi.emit("context", { messages: [] }, ctx)).toEqual([undefined]);
		const newRequest = "Implement daily totals";
		await start(newRequest);
		expect(await pi.emit("context", { messages: [] }, ctx)).toEqual([undefined]);
		const next = await pi.callTool("jev_requirements", { request: newRequest, items: [{ text: newRequest, source: newRequest }] }, ctx);
		expect(toolDetails(next)).toMatchObject({ approved: true });
		expect((await inspect(pi, ctx))["outcome"]).toBeUndefined();
	});
});
