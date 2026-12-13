import { describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { antiSlop, planReview, triage } from "../src/activities.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { createContextArchive } from "../src/context.js";
import { createJevController } from "../src/controller.js";
import { createDiagnosticResults } from "../src/diagnosticResults.js";
import { factCheck } from "../src/factCheck.js";
import { isConsequentialMutation, isNonMutatingCommand } from "../src/gates.js";
import { createToolCatalog } from "../src/guidance.js";
import { freshState, registerTask } from "../src/state.js";
import { answeringJudge, fakeArtifacts, fakeCtx, fakePi, fakeZod, toolResultEvent } from "./helpers.js";

const config = () => DEFAULT_CONFIG;

describe("OMP + DeepSeek optimizations", () => {
	test("tool catalog strips bilingual anti-slop protocol from static descriptions", () => {
		const catalog = createToolCatalog(fakeZod());
		const antiSlopEntry = catalog.find(entry => entry.name === "jev_anti_slop")!;
		const totalChars = catalog.reduce((sum, entry) => sum + entry.description.length, 0);
		expect(antiSlopEntry.description.length).toBeLessThan(600);
		expect(totalChars).toBeLessThan(4500);
	});

	test("before_agent_start keeps systemPrompt stable across quiet and judged turns for KV cache", async () => {
		const pi = fakePi();
		createJevController({ judge: answeringJudge({}).judge, config: config(), zod: fakeZod() }).register(pi.api);
		const ctx = fakeCtx();
		const [quiet] = await pi.emit("before_agent_start", { reason: "prompt", prompt: "Explain parser.ts", systemPrompt: ["Host"] }, ctx);
		const [judged] = await pi.emit("before_agent_start", { reason: "prompt", prompt: "Fix parser.ts", systemPrompt: ["Host"] }, ctx);
		const [research] = await pi.emit("before_agent_start", { reason: "prompt", prompt: "Fact-check this report against sources", systemPrompt: ["Host"] }, ctx);
		expect(quiet).toEqual(judged);
		expect(judged).toEqual(research);
		const prompt = (judged as { systemPrompt: string[] }).systemPrompt.join("\n");
		expect(prompt).toContain("jev_requirements");
		expect(prompt).toContain("jev_acceptance");
		expect(prompt).toContain("jev_fact_check");
	});

	test("gates.ts allows safe null/fd redirects and read-only fd while keeping real writes consequential", () => {
		for (const cmd of ["git log 2>/dev/null", "git status 2>&1", "ls >/dev/null", "fd src", "fd -e ts src 2>/dev/null"]) {
			expect({ cmd, nonMutating: isNonMutatingCommand(cmd) }).toEqual({ cmd, nonMutating: true });
			expect({ cmd, consequential: isConsequentialMutation("bash", { command: cmd }) }).toEqual({ cmd, consequential: false });
		}
		for (const cmd of ["git log > out.txt", "fd -x rm", "fd --exec=rm src"]) {
			expect({ cmd, consequential: isConsequentialMutation("bash", { command: cmd }) }).toEqual({ cmd, consequential: true });
		}
	});

	test("context archive ignores .DS_Store, caches unchanged files, and still rejects tampering", async () => {
		const cwd = await fakeArtifacts({});
		try {
			const archive = createContextArchive(cwd);
			const saved = archive.put({ kind: "owner", origin: "prompt", sessionId: "s1", content: "Fix bug", sequence: 1 });
			const dir = join(cwd, ".omp", "jev", "context");
			await writeFile(join(dir, ".DS_Store"), "mac-finder-meta");
			expect(archive.list().map(item => item.id)).toEqual([saved.id]);
			expect(archive.list().map(item => item.content)).toEqual(["Fix bug"]);
			await writeFile(join(dir, `${saved.id}.json`), JSON.stringify({ corrupted: true }));
			expect(() => archive.list()).toThrow();
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	test("read-only tools run concurrently without waiting on the session mutex", async () => {
		const started: number[] = [];
		const both = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const judge: Parameters<typeof createJevController>[0]["judge"] = async (_state, questions) => {
			started.push(started.length + 1);
			if (started.length === 2) both.resolve();
			await release.promise;
			return { ok: true, answers: questions.map(q => ({ name: q.name, mode: "noul" as const, probability: 0.95, confidence: 0.95 })) };
		};
		const pi = fakePi();
		createJevController({ judge, config: config(), zod: fakeZod() }).register(pi.api);
		const ctx = fakeCtx();
		const call1 = pi.callTool("jev_consult", { mode: "boolean", question: "Q1?", context: "C1", trueMeaning: "y", falseMeaning: "n" }, ctx);
		const call2 = pi.callTool("jev_consult", { mode: "boolean", question: "Q2?", context: "C2", trueMeaning: "y", falseMeaning: "n" }, ctx);
		await Promise.race([
			both.promise,
			new Promise((_, reject) => setTimeout(() => reject(new Error("jev_consult calls were serialized")), 500)),
		]);
		release.resolve();
		await Promise.all([call1, call2]);
		expect(started.length).toBe(2);
	});

	test("jev_plan_review phase=detail supports batch topics[] in one judge call", async () => {
		const planBody = "# Plan\n\n## Step 1\nEdit src/a.ts and test.\n\n## Step 2\nEdit src/b.ts and test.\n";
		const state = freshState();
		const req1 = "Update a";
		const req2 = "Update b";
		registerTask(state, "Update a and b", false);
		state.requirementsApproval = { taskFingerprint: state.task!.fingerprint, items: [req1, req2] };
		const judge = answeringJudge({
			outline_requirement_1: { probability: 0.95 },
			outline_requirement_2: { probability: 0.95 },
			outline_step_1: { probability: 0.95 },
			outline_step_2: { probability: 0.95 },
			detail_1: { label: "ready", confidence: 0.95 },
			detail_2: { label: "ready", confidence: 0.95 },
		});
		const deps = { judge: judge.judge, config: config(), readArtifact: async () => planBody };
		const ev = [{ kind: "user", quote: "Update a and b" }];
		const outline = await planReview(deps, state, {
			phase: "outline",
			steps: [
				{ id: "s1", summary: "Edit a", requirement: req1 },
				{ id: "s2", summary: "Edit b", requirement: req2 },
			],
			evidence: ev,
		});
		expect(outline.ok).toBe(true);
		const callsBefore = judge.calls.length;
		const batch = await planReview(deps, state, {
			phase: "detail",
			plan: "local://plan.md",
			topics: [
				{ id: "s1", section: "Step 1", paths: ["src/a.ts"], requirement: req1 },
				{ id: "s2", section: "Step 2", paths: ["src/b.ts"], requirement: req2 },
			],
			evidence: ev,
		});
		expect(batch.ok).toBe(true);
		expect(judge.calls.length - callsBefore).toBe(1);
		expect(state.planDraft?.details.map(d => d.id)).toEqual(["s1", "s2"]);
	});

	test("jev_anti_slop normalizes whitespace in claims, emits protocol once, and clips long quotes in text", async () => {
		const state = freshState();
		state.request = { text: "Draft memo", weight: "judged" };
		registerTask(state, "Draft memo", true);
		const longPara = `Revenue   grew 12% in Q4. ${"Details here. ".repeat(35)}`;
		let flagged = false;
		const judge: Parameters<typeof createJevController>[0]["judge"] = async (_state, questions) => ({
			ok: true,
			answers: questions.map(q => {
				if (q.mode === "choice") {
					const labels = Object.keys(q.options ?? {});
					const pick = labels.includes("supported") ? "supported" : labels.includes("relevant") ? "relevant" : labels[0]!;
					return { name: q.name, mode: "choice", label: pick, confidence: 0.95 };
				}
				if (q.name.includes("language")) return { name: q.name, mode: "noul", probability: 0.95, confidence: 0.95 };
				if (!flagged && q.name.includes("protocol")) {
					flagged = true;
					return { name: q.name, mode: "noul", probability: 0.95, confidence: 0.95 };
				}
				return { name: q.name, mode: "noul", probability: 0.05, confidence: 0.95 };
			}),
		});
		const deps = { judge, config: config() };
		const baseSubmission = {
			artifact: longPara,
			language: "en",
			register: "memo",
			purpose: "report",
			audience: "team",
			rules: [],
			claims: [
				{
					id: "c1",
					text: "Revenue grew 12% in Q4.",
					kind: "fact",
					evidence: [{ kind: "documentation", quote: "Q4 revenue +12%", sourceClass: "official" }],
				},
			],
		};
		const first = await antiSlop(deps, state, baseSubmission);
		expect(first.ok).toBe(true);
		expect(first.text).toContain("Editing protocol (en):");
		const firstFindings = (first.details?.["findings"] as Array<{ quote?: string }>) ?? [];
		expect(firstFindings[0]?.quote).toBe(longPara.trim());
		expect(first.text).toContain("…\"");

		const second = await antiSlop(deps, state, { ...baseSubmission, artifact: `${longPara} Updated.` });
		expect(second.ok).toBe(true);
		expect(second.text).toContain("already provided earlier in this session");
		expect(second.text.length).toBeLessThan(first.text.length);
	});

	test("triage refuses batches exceeding MAX_QUESTIONS before calling the judge", async () => {
		const state = freshState();
		state.request = { text: "Build app", weight: "judged" };
		const judge = answeringJudge({});
		const outcome = await triage(
			{ judge: judge.judge, config: config() },
			state,
			{ request: "Build app", topics: Array.from({ length: 205 }, (_, i) => `topic_${i}`) },
		);
		expect(outcome.ok).toBe(false);
		expect(judge.calls.length).toBe(0);
	});

	test("diagnosticResults caps stored rows at 100 and normalizes non-whole excerpts", () => {
		const journal = createDiagnosticResults();
		const scope = { objective: "obj", sources: new Map([["doc.md", { kind: "local material" as const, text: "Alpha   Beta\nGamma", whole: true }]]) };
		const binding = { scope, objective: "obj", revision: 1 };
		const tx = journal.begin(binding);
		expect(tx.verify("doc.md", "Alpha Beta Gamma", false)).toBe(true);
		expect(tx.verify("doc.md", "Alpha Beta Gamma", true)).toBe(false);
		expect(tx.verify("doc.md", "Alpha   Beta\nGamma", true)).toBe(true);
		for (let i = 0; i < 120; i += 1) {
			journal.begin(binding).record("jev_consult", `s${i}`, { q: i }, { ok: true, text: "ok", details: {} });
		}
		expect(journal.read("result-1", binding)).toBeUndefined();
		expect(journal.read("result-120", binding)).toBeDefined();
	});

	test("factCheck accepts omitted quote when statement matches artifact with normalized whitespace", async () => {
		const judge = answeringJudge({
			coverage: { label: "complete", confidence: 0.95 },
			objective: { label: "answered", confidence: 0.95 },
			fact_0: { label: "supported", confidence: 0.95 },
			relevance_0: { label: "relevant", confidence: 0.95 },
			section_0: { label: "relevant", confidence: 0.95 },
		});
		const outcome = await factCheck(
			judge.judge,
			freshState(),
			{
				artifact: "Latency   dropped\nby 40%.",
				claims: [{ statement: "Latency dropped by 40%.", evidence: [{ source: "bench.log", quote: "latency -40%" }] }],
			},
			"Verify latency",
			locator => locator === "bench.log" ? { kind: "local material", text: "Result: latency   -40%" } : undefined,
		);
		expect(outcome.ok).toBe(true);
		expect(judge.calls.length).toBe(1);
	});
});
