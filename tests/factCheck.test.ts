import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJevController } from "../src/controller.js";
import { answeringJudge, boundaryConfig, cleanProtocolAnswers, fakeCtx, fakePi, fakeZod, failingJudge, stopEvent, toolDetails, toolResultEvent, toolText } from "./helpers.js";
import { asRecord } from "../src/types.js";

const request = "Research whether this greenhouse trial establishes year-round water savings.";
const source = "trial/config.txt";
const excerpt = "valve_profile=cedar";
const artifact = "A Cedar valve was installed.\n\nThe greenhouse roof is green.";
const params = {
	artifact,
	claims: [
		{ quote: "A Cedar valve was installed.", statement: "The greenhouse trial physically installed a Cedar valve.", evidence: [{ source, quote: excerpt }] },
		{ quote: "The greenhouse roof is green.", statement: "The greenhouse roof is green.", evidence: [] },
	],
};
const start = async (prompt: string, judge = failingJudge("offline")) => {
	const pi = fakePi();
	const ctx = fakeCtx();
	createJevController({ judge, config: boundaryConfig(), zod: fakeZod() }).register(pi.api);
	const promptResult = await pi.emit("before_agent_start", { reason: "prompt", prompt, systemPrompt: [] }, ctx);
	return { pi, ctx, promptResult };
};

test("observed forwarded search requires exactly one continuation when the model skips fact-checking", async () => {
	const { pi, ctx } = await start("Summarize the results.");
	await pi.emit("tool_result", { ...toolResultEvent("write", {}, "results") as object, details: { xdev: { tool: "web_search", args: { query: "trial" } } } }, ctx);
	const context = await pi.emit("context", { messages: [] }, ctx);
	expect(JSON.stringify(context)).toContain("jev_fact_check");
	expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([{ continue: true, additionalContext: expect.stringContaining("jev_fact_check") }]);
	expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
	expect(pi.messages.some(message => message.content.includes("not checked"))).toBe(true);
});

test("a local read for ordinary coding does not require research review; an explicit request does", async () => {
	const { pi, ctx } = await start("Read the project settings.");
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
	const explicit = await start("Проверь факты в приложенном тексте.");
	expect(JSON.stringify(explicit.promptResult)).toContain("jev_fact_check");
});

test("review independently reports evidence scope, irrelevant material and a goal gap", async () => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "proxy" },
		fact_0: { label: "scope_error" }, fact_1: { label: "supported" },
		relevance_0: { label: "relevant" }, relevance_1: { label: "extraneous" },
		section_0: { label: "relevant" }, section_1: { label: "extraneous" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	const result = await pi.callTool("jev_fact_check", params, ctx);
	expect(toolDetails(result)["claims"]).toMatchObject([{ verdict: "scope_error" }, { verdict: "undecidable", relevance: "extraneous" }]);
	expect(toolDetails(result)["sections"]).toMatchObject([{ relevance: "relevant" }, { relevance: "extraneous" }]);
	expect(toolText(result)).toContain(request);
	expect(toolText(result)).toContain(source);
	expect(toolDetails(result)["claims"]).toMatchObject([{ evidence: [{ quote: excerpt }] }, { evidence: [] }]);
	expect(toolText(result)).toContain("proxy");
	expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
});

test.each(["settled", "late"])("a Bash overwrite retires a %s local read without dropping fresh evidence", async timing => {
	const dir = mkdtempSync(join(tmpdir(), "jev-local-read-"));
	try {
		const path = join(dir, "config.txt");
		const old = "valve_profile=cedar";
		const fresh = "valve_profile=enormous-elm";
		writeFileSync(path, old);
		const { pi, ctx } = await start(request, answeringJudge({
			coverage: { label: "complete" }, objective: { label: "answered" },
			fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
		}).judge);
		const read = (toolCallId: string, value: string) => ({
			...asRecord(toolResultEvent("read", { path }, value)), toolCallId,
		});
		const verify = (quote: string) => pi.callTool("jev_fact_check", {
			artifact: quote, claims: [{ quote, statement: quote, evidence: [{ source: path, quote }] }],
		}, ctx).then(toolDetails);
		const oldRead = read("old", old);
		await pi.emit("tool_call", oldRead, ctx);
		if (timing === "settled") await pi.emit("tool_result", oldRead, ctx);
		const previous = timing === "settled" ? await verify(old) : undefined;
		if (previous !== undefined) expect(previous["claims"]).toMatchObject([{ verdict: "supported" }]);
		writeFileSync(path, fresh);
		await pi.emit("tool_result", toolResultEvent("bash", { command: `printf %s ${fresh} > '${path}'` }, ""), ctx);
		if (timing === "late") await pi.emit("tool_result", oldRead, ctx);
		expect((await verify(old))["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }]);
		if (previous !== undefined) {
			const archived = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: previous["resultId"] }, ctx));
			expect(archived["result"]).toMatchObject({ applicability: "historical" });
		}
		const newRead = read("new", fresh);
		await pi.emit("tool_call", newRead, ctx);
		await pi.emit("tool_result", newRead, ctx);
		expect((await verify(fresh))["claims"]).toMatchObject([{ verdict: "supported" }]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("native follow-up preserves the original question and multiline read evidence", async () => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" },
		section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const quote = "Cedar valve installed.\nTested in June only.";
	await pi.emit("tool_result", {
		...toolResultEvent("read", { path: source }, "[trial/config.txt#1234]\n1:Cedar valve installed.\n2:Tested in June only.") as object,
		details: { displayContent: { text: quote, lineNumbers: [1, 2] } },
	}, ctx);
	const [continuation] = await pi.emit("session_stop", stopEvent(), ctx) as { additionalContext: string }[];
	await pi.emit("before_agent_start", { reason: "prompt", prompt: continuation!.additionalContext, systemPrompt: [] }, ctx);
	const result = await pi.callTool("jev_fact_check", {
		artifact: params.claims[0]!.quote,
		claims: [{ ...params.claims[0], evidence: [{ source, quote }] }],
	}, ctx);
	expect(toolDetails(result)["claims"]).toMatchObject([{ verdict: "supported" }]);
	expect(toolText(result)).toContain(request);
});

test("fact-check sources survive a continuation, not an unrelated objective", async () => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const draft = params.claims[0]!;
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	const verify = () => pi.callTool("jev_fact_check", { artifact: draft.quote, claims: [draft] }, ctx).then(toolDetails);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
	await pi.emit("before_agent_start", { reason: "prompt", prompt: "Continue the same fact-check." }, ctx);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
	await pi.emit("before_agent_start", { reason: "prompt", prompt: "Research a separate greenhouse trial." }, ctx);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }]);
});

test.each(["empty read", "failed read", "32 newer sources", "unrelated read"])("a registered continuation keeps only current evidence after %s", async mode => {
	const judge = answeringJudge({
		coverage: question => question.mode === "choice" ? { label: "complete" } : { probability: 0.95 },
		item_1: { probability: 0.95 }, owner_update: { label: "continue" }, owner_requirement_1: { probability: 0.95 },
		objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const registered = await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx);
	expect(toolDetails(registered)["approved"]).toBe(true);
	const draft = params.claims[0]!;
	const verify = () => pi.callTool("jev_fact_check", { artifact: draft.quote, claims: [draft] }, ctx).then(toolDetails);
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
	await pi.emit("before_agent_start", { reason: "prompt", prompt: "Continue the same fact-check." }, ctx);
	if (mode.endsWith("read")) {
		const failed = mode === "failed read";
		const unrelated = mode === "unrelated read";
		await pi.emit("tool_result", toolResultEvent("read", { path: unrelated ? "trial/roof.txt" : source },
			failed ? "File no longer exists" : unrelated ? "Roof is green" : "", failed), ctx);
	} else {
		for (const i of Array(32).keys()) {
			await pi.emit("tool_result", toolResultEvent("read", { path: `trial/source-${i}.txt` }, `New reading ${i}`), ctx);
		}
	}
	expect((await verify())["claims"]).toMatchObject([{ verdict: mode === "unrelated read" ? "supported" : "unverified_excerpt" }]);
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
});

test.each(["foreground", "background", "late launch", "same scope"])("fact-check retains Bash source ownership across %s receipts", async mode => {
	const judge = answeringJudge({
		coverage: question => question.mode === "choice" ? { label: "complete" } : { probability: 0.95 },
		item_1: { probability: 0.95 }, owner_update: { label: "replace" }, owner_requirement_1: { probability: 0.95 },
		objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const registered = await pi.callTool("jev_requirements", { items: [{ text: request, source: request }] }, ctx);
	expect(toolDetails(registered)["approved"]).toBe(true);
	const command = `cat ${source}`;
	const id = "old-source";
	const old = { ...asRecord(toolResultEvent("bash", { command }, excerpt)), toolCallId: id };
	const launched = { ...old, details: { async: { jobId: id, state: "running", type: "bash" } } };
	await pi.emit("tool_call", { ...old, type: "tool_call" }, ctx);
	if (mode === "background" || mode === "same scope") await pi.emit("tool_result", launched, ctx);
	if (mode !== "same scope") {
		await pi.emit("before_agent_start", { reason: "prompt", prompt: "Research a separate greenhouse trial." }, ctx);
	}
	if (mode === "foreground") await pi.emit("tool_result", old, ctx);
	else {
		if (mode === "late launch") await pi.emit("tool_result", launched, ctx);
		await pi.emit("context", { messages: [{
			role: "custom", customType: "async-result", timestamp: Date.now() + 100,
			details: { jobs: [{ jobId: id, type: "bash", status: "completed", resultText: excerpt }] },
		}] }, ctx);
	}
	const claim = { ...params.claims[0], evidence: [{ source: command, quote: excerpt }] };
	const verify = () => pi.callTool("jev_fact_check", { artifact: claim.quote, claims: [claim] }, ctx).then(toolDetails);
	expect((await verify())["claims"]).toMatchObject([{ verdict: mode === "same scope" ? "supported" : "unverified_excerpt" }]);
	await pi.emit("tool_result", toolResultEvent("bash", { command }, excerpt), ctx);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
});

test("Git reads keep independent citations across a late result, a workspace edit and a failed reread", async () => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const path = `${source}:1-4:raw`;
	const read = (rev: string, text: string) => ({
		...asRecord(toolResultEvent("read", { path, rev }, text)), toolCallId: rev,
	});
	const old = read("main~1", excerpt);
	const recent = read("release/v2", "valve_profile=elm");
	await pi.emit("tool_call", old, ctx);
	await pi.emit("tool_call", recent, ctx);
	await pi.emit("tool_result", recent, ctx);
	await pi.emit("tool_result", toolResultEvent("read", { path }, "working copy"), ctx);
	await pi.emit("tool_result", old, ctx);
	const verify = async (locator: string, quote: string, verdict: string) => {
		const claim = { ...params.claims[0], evidence: [{ source: locator, quote }] };
		const details = toolDetails(await pi.callTool("jev_fact_check", { artifact: claim.quote, claims: [claim] }, ctx));
		expect(details["claims"]).toMatchObject([{ verdict }]);
	};
	await verify(path, "working copy", "supported");
	await pi.emit("tool_result", toolResultEvent("write", { path: source, content: "updated" }, "OK"), ctx);
	await verify(path, "working copy", "unverified_excerpt");
	await verify(`git-rev://main~1:${path}`, excerpt, "supported");
	await verify(`git-rev://release/v2:${path}`, "valve_profile=elm", "supported");
	await pi.emit("tool_result", toolResultEvent("read", { path, rev: "main~1" }, "not found", true), ctx);
	await verify(`git-rev://main~1:${path}`, excerpt, "unverified_excerpt");
	await verify(`git-rev://release/v2:${path}`, "valve_profile=elm", "supported");
});

test.each(["failed batch", "path list", "write after trailing raw selector"])("fact-check invalidates only local source aliases affected by %s", async mode => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, fact_1: { label: "supported" }, relevance_0: { label: "relevant" },
		relevance_1: { label: "relevant" }, section_0: { label: "relevant" }, section_1: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const alias = mode === "write after trailing raw selector" ? `${source}:1-4:raw` : `${source}:raw:1-4`;
	const clean = "trial/roof.txt";
	await pi.emit("tool_result", toolResultEvent("read", { path: alias }, excerpt), ctx);
	await pi.emit("tool_result", toolResultEvent("read", { path: clean }, "The greenhouse roof is green."), ctx);
	const verify = () => pi.callTool("jev_fact_check", { ...params, claims: [
		{ ...params.claims[0], evidence: [{ source: alias, quote: excerpt }] },
		{ ...params.claims[1], evidence: [{ source: clean, quote: "The greenhouse roof is green." }] },
	] }, ctx).then(toolDetails);
	expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }, { verdict: "supported" }]);
	if (mode === "failed batch") {
		await pi.emit("tool_result", toolResultEvent("edit", { input: "*** Begin Patch\n[./trial/config.txt#1234]\nPUT 1.=1:\n+valve_profile=elm\n[trial/crop.txt#5678]\nREM\n*** End Patch" },
			"Updated config.txt; could not remove crop.txt", true), ctx);
	} else if (mode === "write after trailing raw selector") {
		await pi.emit("tool_result", toolResultEvent("write", { path: source, content: "valve_profile=elm" }, "Updated config.txt"), ctx);
	} else {
		await pi.emit("tool_result", toolResultEvent("ast_edit", { paths: ["./trial/config.txt", "trial/crop.txt"] }, "Updated two files"), ctx);
	}
	expect((await verify())["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }, { verdict: "supported" }]);
});

test.each(["affected edit", "unrelated edit", "newer read", "new objective", "new diagnostic mode"])(
	"fact-check binds a delayed read to its file and task (%s)", async mode => {
		const judge = answeringJudge({
			coverage: { label: "complete" }, objective: { label: "answered" },
			fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
		});
		const { pi, ctx } = await start(request, judge.judge);
		const path = `${source}:raw:1-4`;
		const read = (toolCallId: string, text: string) => ({
			...asRecord(toolResultEvent("read", { path }, text)), toolCallId,
		});
		const old = read("old-read", excerpt);
		await pi.emit("tool_call", { ...old, type: "tool_call" }, ctx);
		if (mode === "newer read") {
			const fresh = read("new-read", "valve_profile=elm");
			await pi.emit("tool_call", { ...fresh, type: "tool_call" }, ctx);
			await pi.emit("tool_result", fresh, ctx);
		} else if (mode === "new objective") {
			await pi.emit("before_agent_start", { reason: "prompt", prompt: "Check a different trial." }, ctx);
		} else if (mode === "new diagnostic mode") {
			pi.callCommand("jev", "off", ctx);
			pi.callCommand("jev", "on", ctx);
			await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		} else {
			const changed = mode === "affected edit" ? `./${source}` : "trial/roof.txt";
			await pi.emit("tool_result", toolResultEvent("write", { path: changed, content: "Updated" }, "Wrote file"), ctx);
		}
		await pi.emit("tool_result", old, ctx);
		const claim = { ...params.claims[0], evidence: [{ source: path, quote: excerpt }] };
		const verify = () => pi.callTool("jev_fact_check", { artifact: claim.quote, claims: [claim] }, ctx).then(toolDetails);
		expect((await verify())["claims"]).toMatchObject([
			{ verdict: mode === "unrelated edit" ? "supported" : "unverified_excerpt" },
		]);
		const confirmed = read("confirmed-read", excerpt);
		await pi.emit("tool_call", { ...confirmed, type: "tool_call" }, ctx);
		await pi.emit("tool_result", confirmed, ctx);
		expect((await verify())["claims"]).toMatchObject([{ verdict: "supported" }]);
	},
);

test.each(["empty read", "failed read", "empty Bash output", "failed Bash command", "empty background Bash", "failed background Bash", "late mutation from prior mode"])(
	"fact-check expires an earlier quote after %s", async event => {
		const judge = answeringJudge({
			coverage: { label: "complete" }, objective: { label: "answered" },
			fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
		});
		const { pi, ctx } = await start(request, judge.judge);
		const bash = event.includes("Bash");
		const locator = bash ? `cat ${source}` : source;
		const nativeRead = (text: string, isError = false) => pi.emit("tool_result", toolResultEvent(
			bash ? "bash" : "read", bash ? { command: locator } : { path: locator }, text, isError,
		), ctx);
		const oldCommand = {
			...asRecord(toolResultEvent("bash", { command: "update-trial" }, "Trial updated")), toolCallId: "old-writer",
		};
		if (event === "late mutation from prior mode") {
			await pi.emit("tool_call", { ...oldCommand, type: "tool_call" }, ctx);
			pi.callCommand("jev", "off", ctx);
			pi.callCommand("jev", "on", ctx);
			await pi.emit("before_agent_start", { reason: "prompt", prompt: request }, ctx);
		}
		await nativeRead(excerpt);
		const claim = { ...params.claims[0], evidence: [{ source: locator, quote: excerpt }] };
		const verify = () => pi.callTool("jev_fact_check", { artifact: claim.quote, claims: [claim] }, ctx).then(toolDetails);
		const previous = await verify();
		expect(previous["claims"]).toMatchObject([{ verdict: "supported" }]);
		if (event === "late mutation from prior mode") await pi.emit("tool_result", oldCommand, ctx);
		else if (event.includes("background")) {
			await pi.emit("tool_result", {
				...asRecord(toolResultEvent("bash", { command: locator }, "Started")),
				details: { async: { jobId: "fresh-source", state: "running", type: "bash" } },
			}, ctx);
			const job = event.startsWith("failed") ? { status: "failed", errorText: "Source is no longer available" }
				: { status: "completed", resultText: "" };
			await pi.emit("context", { messages: [{
				role: "custom", customType: "async-result", timestamp: Date.now() + 100,
				details: { jobs: [{ jobId: "fresh-source", type: "bash", ...job }] },
			}] }, ctx);
		} else if (event.startsWith("failed")) await nativeRead("Source is no longer available", true);
		else await nativeRead("");
		const historical = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: previous["resultId"] }, ctx));
		expect(historical["result"]).toMatchObject({ applicability: "historical" });
		expect((await verify())["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }]);
	},
);

test.each([
	["foreground", "completed"],
	["background", "completed"],
	["foreground", "failed"],
	["late launch receipt", "completed"],
	["late foreground result", "completed"],
	["unrelated", "completed"],
])("fact-check preserves newer %s evidence after a late %s job", async (mode, status) => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	const command = `cat ${source}`;
	const recent = "valve_profile=elm";
	const running = (jobId: string) => ({
		...asRecord(toolResultEvent("bash", { command, async: true }, "Started")),
		toolCallId: jobId,
		details: { async: { jobId, state: "running", type: "bash" } },
	});
	const launch = (jobId: string) => pi.emit("tool_result", running(jobId), ctx);
	const settle = (jobId: string, resultText: string, jobStatus = "completed") => pi.emit("context", {
		messages: [{ role: "custom", customType: "async-result", timestamp: Date.now() + 100,
			details: { jobs: [{ jobId, type: "bash", status: jobStatus, resultText }] } }],
	}, ctx);
	const reordered = mode.startsWith("late ");
	const old = mode === "late foreground result"
		? { ...asRecord(toolResultEvent("bash", { command }, excerpt)), toolCallId: "old-command" }
		: running("old-command");
	if (reordered) await pi.emit("tool_call", { ...old, type: "tool_call" }, ctx);
	else await launch("old-command");
	if (mode === "background") {
		await launch("new-command");
		await settle("new-command", recent);
	} else {
		const newer = { ...asRecord(toolResultEvent("bash", {
			command: mode === "unrelated" ? "cat trial/roof.txt" : command,
		}, recent)), toolCallId: "new-command" };
		if (reordered) await pi.emit("tool_call", { ...newer, type: "tool_call" }, ctx);
		await pi.emit("tool_result", newer, ctx);
	}
	if (reordered) await pi.emit("tool_result", old, ctx);
	await settle("old-command", excerpt, status);
	const verify = (quote: string) => {
		const claim = { ...params.claims[0], evidence: [{ source: command, quote }] };
		return pi.callTool("jev_fact_check", { artifact: claim.quote, claims: [claim] }, ctx).then(toolDetails);
	};
	expect((await verify(mode === "unrelated" ? excerpt : recent))["claims"]).toMatchObject([{ verdict: "supported" }]);
	expect((await verify(mode === "unrelated" ? recent : excerpt))["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }]);
});

test("anti-slop consumes the same draft's unresolved fact instead of trusting the submitted source label", async () => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
		...cleanProtocolAnswers(), language_1: { probability: 0.01 }, meta_1: { probability: 0.01 },
		relevance_1: { label: "serves" }, claim_1: { label: "supported" },
	});
	const { pi, ctx } = await start("Review and publish the report.", judge.judge);
	const artifact = "The report counted one record.";
	const ref = { source, quote: "Total records: one." };
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, "Total records: two."), ctx);
	const fact = toolDetails(await pi.callTool("jev_fact_check", {
		artifact, claims: [{ quote: artifact, statement: artifact, evidence: [ref] }],
	}, ctx));
	expect(fact["claims"]).toMatchObject([{ verdict: "unverified_excerpt" }]);
	const review = toolDetails(await pi.callTool("jev_anti_slop", {
		artifact, language: "English", register: "plain", purpose: "report the count", audience: "readers", rules: [],
		claims: [{ id: "count", text: artifact, kind: "fact", evidence: [{ ...ref, kind: "documentation", sourceClass: "official" }] }],
	}, ctx));
	expect(review).toMatchObject({ kind: "unclear", claims: [{ trust: "unverified", verdict: "unverified_excerpt" }] });
	expect(judge.calls.at(-1)?.questions.map(question => question.name)).not.toContain("claim_1");
	const saved = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: review["resultId"] }, ctx));
	expect(saved["result"]).toMatchObject({ prior: [fact["resultId"]], applicability: "current" });
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, ref.quote), ctx);
	const stale = toolDetails(await pi.callTool("jev_context", { action: "result", sourceId: review["resultId"] }, ctx));
	expect(stale["result"]).toMatchObject({ applicability: "historical" });
});

test("an excerpt invented for an observed source is not support; omitted claims are not covered", async () => {
	const judge = answeringJudge({
		coverage: { label: "incomplete" }, objective: { label: "answered" },
		fact_0: { label: "supported" }, relevance_0: { label: "relevant" },
		section_0: { label: "relevant" }, section_1: { label: "relevant" },
	});
	const { pi, ctx } = await start(request, judge.judge);
	await pi.emit("tool_result", toolResultEvent("read", { path: source }, excerpt), ctx);
	const result = await pi.callTool("jev_fact_check", { ...params, claims: [
		{ ...params.claims[0], evidence: [{ source, quote: "Installed a Cedar valve." }] },
	] }, ctx);
	expect(toolDetails(result)["coverage"]).toBe("incomplete");
	expect(toolDetails(result)["claims"]).toMatchObject([{
		verdict: "unverified_excerpt", nextAction: "reopen_source", evidence: [{ verified: false }],
	}]);
	expect(toolText(result)).toContain("Reopen");
});

test("judge outage remains unavailable and does not request a second attempt", async () => {
	const { pi, ctx } = await start(request);
	const result = await pi.callTool("jev_fact_check", params, ctx);
	expect(toolDetails(result)["kind"]).toBe("unavailable");
	expect(toolDetails(result)["artifactDigest"]).toMatch(/^[a-f0-9]{64}$/);
	expect(await pi.emit("session_stop", stopEvent(), ctx)).toEqual([undefined]);
});

const tableSource = "https://arxiv.org/pdf/2611.02155#page=10";
const tableRow = "|Jev 1.14|89.3 2.49|86.8 30.6|3.1|98.2 0.83|97.4 4.8|1.3 120|151 0.46|";
const tableHeadings = "||Def., single preamble|||Opus examples||Latency (ms)||\n|---|---|---|---|---|---|---|---|---|---|\n|Model|Recall FPR|J Intr.|Miss Recall|FPR|J Intr.|Miss p50|p95 $/1k|";
const tableCaption = "Def.: definitions alone with the single shared preamble; Opus: definitions with Opus-authored examples. Recall, FPR, Intr. and Miss are percentages;";

test.each([
	{ label: "unlabeled row", recall: "98.2%", excerpts: [tableRow], answer: "insufficient_context", confidence: 0.97, verdict: "insufficient_context", nextAction: "add_context", guidance: "headings" },
	{ label: "complete evidence", recall: "98.2%", excerpts: [tableRow, tableHeadings, tableCaption], answer: "supported", confidence: 0.97, verdict: "supported", nextAction: "keep", guidance: "supported" },
	{ label: "value from the wrong condition", recall: "89.3%", excerpts: [tableRow, tableHeadings, tableCaption], answer: "contradicted", confidence: 0.97, verdict: "contradicted", nextAction: "correct_claim", guidance: "Correct or remove" },
	{ label: "low confidence with verified context", recall: "98.2%", excerpts: [tableRow, tableHeadings, tableCaption], answer: "supported", confidence: 0.55, verdict: "unclear", nextAction: "leave_unresolved", guidance: "confidence" },
])("fact-check gives a distinct action for $label", async scenario => {
	const judge = answeringJudge({
		coverage: { label: "complete" }, objective: { label: "answered" },
		fact_0: { label: scenario.answer, confidence: scenario.confidence },
		relevance_0: { label: "relevant" }, section_0: { label: "relevant" },
	});
	const { pi, ctx } = await start("Fact-check the claimed recall under the Opus condition in Table 3.", judge.judge);
	await pi.emit("tool_result", toolResultEvent("read", { path: tableSource }, [tableHeadings, tableRow, tableCaption].join("\n")), ctx);
	const statement = `Under the Opus condition in Table 3, Jev 1.14 achieved ${scenario.recall} recall.`;
	const evidence = scenario.excerpts.map(quote => ({ source: tableSource, quote }));
	const result = await pi.callTool("jev_fact_check", { artifact: statement, claims: [{ quote: statement, statement, evidence }] }, ctx);
	expect(toolDetails(result)["claims"]).toMatchObject([{
		verdict: scenario.verdict, nextAction: scenario.nextAction,
		evidence: evidence.map(ref => ({ ...ref, verified: true })),
	}]);
	expect(toolText(result)).toContain(scenario.guidance);
	const submitted = asRecord(judge.calls[0]?.state)?.["claims"];
	expect(submitted).toMatchObject([{ statement, evidence }]);
});

test("a claim whose statement occurs verbatim in the draft needs no separate quote", async () => {
	const { pi, ctx } = await start(request);
	const result = await pi.callTool("jev_fact_check", { artifact, claims: [{ statement: "The greenhouse roof is green.", evidence: [] }] }, ctx);
	expect(toolText(result)).not.toContain("Fact-check not run");
});

test("a claim that is not in the draft names the claim it cannot quote", async () => {
	const { pi, ctx } = await start(request);
	const result = await pi.callTool("jev_fact_check", { artifact, claims: [{ statement: "The trial saved 40% water.", evidence: [] }] }, ctx);
	expect(toolText(result)).toContain("Fact-check not run: claim 1");
});
