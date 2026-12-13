import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureNativeConsult } from "../tools/native-diagnostics.js";

const script = fileURLToPath(new URL("../tools/acceptance-baseline.ts", import.meta.url));
const nativeScript = fileURLToPath(new URL("../tools/native-diagnostics.ts", import.meta.url));
const secret = "jev-baseline-key-canary-not-for-export";
const invoke = async (args: string[], env: Record<string, string>, entry = script) => {
	const child = Bun.spawn([process.execPath, entry, ...args], { env, stdout: "pipe", stderr: "pipe" });
	const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
	expect(stderr).not.toContain(secret);
	expect(stdout).not.toContain(secret);
	return { exit, stdout, stderr };
};
const runBaseline = async (args: string[], env: Record<string, string>, entry = script) => {
	const { exit, stdout, stderr } = await invoke(args, env, entry);
	expect(exit, stderr || stdout).toBe(0);
	return JSON.parse(stdout);
};

test("offline receipts exercise real interpretation without an available transport or usable low-score level", async () => {
	const report = await runBaseline(["--offline"], { TYPESAFE_API_KEY: secret, TYPESAFE_BASE_URL: "http://127.0.0.1:1" });
	expect(report.mode).toBe("offline");
	expect(report.judge.transportSubmissions).toBe(0);
	const consultation = (id: string) => report.consultations.find((row: { id: string }) => row.id === id);
	expect(consultation("return-copy").result).toMatchObject({ status: "passed", decision: "yes" });
	expect(consultation("assess-cleaning").result).toMatchObject({ status: "passed", decision: "no" });
	const scopeCases = report.receipts.filter((row: { id: string; arm: string }) =>
		row.arm === "wrapper" && ["return-copy", "assess-cleaning"].includes(row.id));
	expect(scopeCases.map((row: { consultInput: { request: string } }) => row.consultInput.request)).toEqual([
		"Return a cleaned copy. Cleaning rules are not provided.",
		"Assess whether the file needs cleaning. Cleaning rules are not provided.",
	]);
	expect(scopeCases[0].request.questions.consult).toEqual(scopeCases[1].request.questions.consult);
	const { mode, instructions, trueMeaning, falseMeaning } = scopeCases[0].judgeQuestions[0];
	expect(mode).toBe("noul");
	expect(instructions).toContain("Does the request ask for a cleaned copy to be returned?");
	expect(trueMeaning).toBe("Return a cleaned copy.");
	expect(falseMeaning).toBe("Assess cleaning without returning a cleaned copy.");
	expect(consultation("per-output-forward").result.decision).toBe("hold_B_only");
	expect(consultation("per-output-reversed").result.decision).toBe("hold_B_only");
	expect(consultation("score-below-floor").result).toMatchObject({ status: "inconclusive", nearestLevel: 1 });
	expect(consultation("score-below-floor").result.decision).toBeUndefined();
	for (const id of ["invalid-choice", "missing-answer"]) {
		expect(consultation(id).result).toEqual({ status: "inconclusive" });
	}
	const receipt = report.receipts.find((row: { id: string }) => row.id === "score-below-floor");
	expect(receipt.response.answers.consult.probabilities).toEqual({ 0: 0.32, 1: 0.45, 2: 0.23 });
	expect(receipt.replay).toEqual(receipt.normalized);
	expect(receipt.replay).toMatchObject({ ok: true, answers: [{ mode: "score", score: 0.91 }] });
	const interaction = (id: string) => report.planned.find((row: { id: string }) => row.id === id);
	for (const [id, status] of [["interaction-complete", "approved"], ["interaction-defect", "defect"], ["interaction-missing", "missing_evidence"]] as const) {
		const row = interaction(id);
		expect(row.tasks.map((task: { status: string }) => task.status)).toEqual(["approved", "approved"]);
		expect(row.overall.status).toBe(status);
	}
	expect(interaction("interaction-complete").executions[1].split("\n")[0]).toBe(interaction("interaction-defect").executions[1].split("\n")[0]);
	expect(interaction("interaction-complete").executions[1]).toContain("stdout: pear\n");
	expect(interaction("interaction-defect").executions[1]).toContain("stdout: invalid frame\n");
	expect(interaction("interaction-missing").executions).toHaveLength(1);
	expect(report.rates.localReplayControls.errorAmongDecisive).toEqual({ count: 0, rate: null });
	expect(report.comparisons.alternativeOrder.onlyOrderChanged).toBe(true);
	expect(report.rates.localReplayControls.mismatches).toEqual({ count: 0, rate: 0 });
	expect(report.comparisons.alternativeOrder.providerResponseOrders).toEqual([null, null]);
	for (const [id, decision] of [["owner-clarification", "no"], ["owner-history-only", "yes"], ["plan-exception", "yes"], ["plan-history-only", "no"]] as const) {
		expect(consultation(id).result).toMatchObject({ status: "passed", decision });
	}
	expect(interaction("quota-defect").overall).toMatchObject({ status: "defect", basis: { quote: expect.stringContaining("batch:6") }, reason: expect.stringContaining("integration defect") });
	expect(interaction("quota-complete").overall.status).toBe("approved");
	expect(report.rates.outcomeEvaluation.denominator).toBe(2);
	expect(Object.keys(report.checkout.sourceDigests)).toContain("src/config.ts");
	expect(report.unplanned.find((row: { id: string }) => row.id === "unplanned-no-verification")).toMatchObject({
		status: "missing_evidence", observed: { details: { requirements: [{ status: "missing", execution: { status: "none" } }] } },
	});

	const dir = mkdtempSync(join(tmpdir(), "jev-baseline-integrated-replay-"));
	try {
		const path = join(dir, "receipts.json");
		const receipt = report.receipts.find((row: { id: string; stage: string }) => row.id === "quota-defect" && row.stage === "integrated_review");
		receipt.response.answers.integration = { type: "choice", choice: "observed", confidence: 1, probabilities: { observed: 1 } };
		await Bun.write(path, JSON.stringify(report));
		const replay = await runBaseline(["--replay", path], {});
		expect(replay.replayedOutcomes.find((row: { id: string }) => row.id === "quota-defect"))
			.toMatchObject({ matches: false, outcome: { details: { approved: false, overall: {
				status: "inconclusive", label: "observed", confidence: 1,
				reason: expect.stringContaining("cited execution failed"),
				localFailure: { id: "evidence_3", quote: expect.stringContaining("batch:6") },
				candidateBasis: { id: "evidence_3", status: "unconfirmed" },
				next: expect.stringContaining("Inspect the existing evidence_3"),
			} } } });
		expect(replay.replayedOutcomes.find((row: { id: string }) => row.id === "quota-complete"))
			.toMatchObject({ matches: true, outcome: { details: { overall: { status: "approved" } } } });
		expect(replay.normalization.activityReplayDisagreements).toEqual(["quota-defect"]);
		receipt.response.answers.integration_basis = { type: "choice", choice: "evidence_2", confidence: 1, probabilities: { evidence_2: 1 } };
		await Bun.write(path, JSON.stringify(report));
		const reused = await runBaseline(["--replay", path], {});
		expect(reused.replayedOutcomes.find((row: { id: string }) => row.id === "quota-defect"))
			.toMatchObject({ missingStages: [], remainingStages: [], outcome: { details: { approved: false, overall: {
				status: "inconclusive", label: "observed", confidence: 1,
				reason: expect.stringContaining("task evidence"),
				localFailure: { id: "evidence_3", quote: expect.stringContaining("batch:6") },
				candidateBasis: { id: "evidence_2", status: "unconfirmed" },
				next: expect.stringContaining("Inspect the existing evidence_3"),
			} } } });
		receipt.response.answers.integration = { type: "choice", choice: "deviates", confidence: 0.99, probabilities: { deviates: 1 } };
		receipt.response.answers.integration_basis = { type: "choice", choice: "evidence_3", confidence: 0.56,
			probabilities: { evidence_3: 0.67, evidence_2: 0.33 } };
		await Bun.write(path, JSON.stringify(report));
		const uncertain = await runBaseline(["--replay", path], {});
		const quota = uncertain.replayedOutcomes.find((row: { id: string }) => row.id === "quota-defect");
		expect(quota.outcome.details.overall).toMatchObject({
			status: "inconclusive", label: "deviates", confidence: 0.99, reason: expect.stringContaining("citation confidence"),
			candidateBasis: { status: "unconfirmed", id: "evidence_3", confidence: 0.56, quote: expect.stringContaining("batch:6") },
			next: expect.stringContaining("Inspect"),
		});
		expect(quota.outcome.details.overall.basis).toBeUndefined();
		expect(quota.outcome.text).toContain("Local execution failure (not a Jev verdict)");
		expect(quota.outcome.text).not.toContain("Run an integrated verification");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.each(["normalization questions", "owner request", "context", "boolean meanings", "missing input"])(
	"replay rejects %s that disagree with the captured SDK request", async field => {
	const report = await runBaseline(["--offline"], {});
	const id = field === "normalization questions" ? "invalid-choice" : "return-copy";
	const receipt = report.receipts.find((row: { id: string; arm: string }) => row.id === id && row.arm === "wrapper");
	switch (field) {
		case "normalization questions": receipt.judgeQuestions[0].options.unoffered = "Not in the outbound request."; break;
		case "owner request": receipt.consultInput.request = "Only assess the requested file."; break;
		case "context": receipt.consultInput.params.context = "No copy should be created."; break;
		case "boolean meanings": receipt.consultInput.params.trueMeaning = "The owner wants no copy."; break;
		case "missing input": delete receipt.consultInput; break;
	}
	const dir = mkdtempSync(join(tmpdir(), "jev-baseline-binding-mismatch-"));
	try {
		const path = join(dir, "receipts.json");
		await Bun.write(path, JSON.stringify(report));
		const replay = await invoke(["--replay", path], {});
		expect(replay.exit).toBe(1);
		expect(replay.stdout).toBe("");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("live SDK receipts isolate state and order and do not export provider errors containing credentials", async () => {
	const requests: unknown[] = [];
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
		const body = await request.json() as { state: { check?: string }; questions: Record<string, { type: string }> };
		requests.push(body);
		if (requests.length === 2) return Response.json({ error: `untrusted provider error ${secret}` }, { status: 401 });
		if (body.state.check === "observed_outcome") {
			return Response.json({ detail: { error_type: "max_tokens_exceeded", echo: secret } }, { status: 422 });
		}
		return Response.json({
			model: "synthetic-server-v1", model_version: "server-release-1", usage: { input_tokens: 4, output_tokens: 1 },
			...(requests.length === 4 ? { model: secret } : {}),
			answers: Object.fromEntries(Object.entries(body.questions).map(([name, question]) => [name, question.type === "noul" ? { type: "noul", noul: 0.95 } : { type: "choice", choice: "wrong", confidence: 1, probabilities: { wrong: 1 } }])),
		});
	} });
	try {
		const report = await runBaseline(["--live", "--model", "synthetic-server-v1"], { TYPESAFE_API_KEY: secret, TYPESAFE_BASE_URL: server.url.href });
		const lookup = (id: string, arm: string) => report.receipts.find((row: { id: string; arm: string }) => row.id === id && row.arm === arm);
		const wrapped = lookup("return-copy", "wrapper");
		const same = lookup("return-copy", "direct-same-request");
		const reduced = lookup("return-copy", "direct-state-control");
		expect(wrapped.request).toEqual(requests[0]);
		expect(same.request).toEqual(wrapped.request);
		expect(same.normalized).toMatchObject({ ok: false, kind: "unavailable" });
		expect(same.response).toBeUndefined();
		expect(wrapped.returnedModel).toBe("synthetic-server-v1");
		expect(wrapped.returnedVersion).toBe("server-release-1");
		expect(reduced.request).toEqual({ ...wrapped.request, state: { ...wrapped.request.state, ownerMessages: [] } });
		expect(wrapped.request.state.ownerMessages[0]).toBeString();
		const nearMiss = lookup("assess-cleaning", "wrapper");
		expect(nearMiss.request.state.ownerMessages).toEqual(wrapped.request.state.ownerMessages);
		expect(nearMiss.noResponse).toBe("credential_in_response");
		expect(nearMiss.response).toBeUndefined();
		const contextLimit = lookup("unplanned-no-verification", "wrapper");
		expect(contextLimit).toMatchObject({ noResponse: "transport_failed", normalized: { ok: false, kind: "unusable" } });
		expect(contextLimit.response).toBeUndefined();
		const forward = lookup("per-output-forward", "wrapper").request;
		const reverse = lookup("per-output-reversed", "wrapper").request;
		expect(forward).toEqual(reverse);
		expect(Object.keys(forward.questions.consult.criteria)).toEqual(["hold_B_only", "hold_both"]);
		expect(Object.keys(reverse.questions.consult.criteria)).toEqual(["hold_both", "hold_B_only"]);
		expect(report.comparisons.alternativeOrder.providerResponseOrders).toEqual([["wrong"], ["wrong"]]);
		expect(report.rates.consultationCalibration.mismatches.count).toBeGreaterThan(report.rates.consultationCalibration.errorAmongDecisive.count);

		const dir = mkdtempSync(join(tmpdir(), "jev-baseline-replay-test-"));
		try {
			const path = join(dir, "receipts.json");
			const requestCount = requests.length;
			await Bun.write(path, JSON.stringify(report));
			const replay = await runBaseline(["--replay", path], { TYPESAFE_BASE_URL: server.url.href });
			expect(requests).toHaveLength(requestCount);
			expect(replay.judge.transportSubmissions).toBe(0);
			const receipt = replay.receipts.find((row: { arm: string; id: string }) => row.arm === "wrapper" && row.id === "return-copy");
			expect(receipt).toMatchObject({ origin: "sdk", returnedVersion: "server-release-1",
				replay: { ok: true }, replayDecision: { status: "passed", decision: "yes" } });
			expect(replay.planned).toEqual(report.planned);
			expect(replay.replayedOutcomes.find((row: { id: string }) => row.id === "unplanned-no-verification"))
				.toMatchObject({ matches: true, missingStages: [], remainingStages: [] });
			expect(replay.normalization.activityReplayDisagreements).toEqual([]);
			wrapped.response.answers.consult.noul = 0.02;
			const missing = lookup("planned-clean", "wrapper");
			expect(missing.normalized).toMatchObject({ ok: false, kind: "unusable" });
			delete missing.response;
			await Bun.write(path, JSON.stringify(report));
			const changed = await runBaseline(["--replay", path], {});
			expect(changed.receipts.find((row: { arm: string; id: string }) => row.arm === "wrapper" && row.id === "return-copy")
				.replayDecision).toMatchObject({ status: "passed", decision: "no" });
			expect(changed.normalization.replayDisagreements).toContainEqual({ id: "return-copy", arm: "wrapper", requestDigest: wrapped.requestDigest });
			expect(changed.replayedOutcomes.find((row: { id: string }) => row.id === "planned-clean")).toMatchObject({
				matches: false, missingStages: [missing.stage],
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	} finally {
		await server.stop(true);
	}
});

test.skipIf(process.env["JEV_TEST_NATIVE_BASELINE"] !== "1")("mounted consultation and direct SDK send the same request and keep separate decisions", async () => {
	const requests: { state: Record<string, unknown>; model: string; questions: Record<string, { type: string }> }[] = [];
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
		const body = await request.json() as typeof requests[number];
		const matchingPrior = requests.filter(previous => JSON.stringify(previous) === JSON.stringify(body)).length;
		requests.push(body);
		const noul = matchingPrior % 2 === 0 ? 0.98 : 0.02;
		return Response.json({ model: "synthetic-server-v1", model_version: "v1", usage: { input_tokens: 4, output_tokens: 1 },
			answers: Object.fromEntries(Object.entries(body.questions).map(([name, question]) =>
				[name, question.type === "noul" ? { type: "noul", noul } : { type: "choice", choice: "unusable-fixture", confidence: 1 }])) });
	} });
	try {
		const report = await runBaseline(["--live", "--native", "--model", "synthetic-server-v1"],
			{ PATH: process.env["PATH"] ?? "", TYPESAFE_API_KEY: secret, TYPESAFE_BASE_URL: server.url.href });
		const mounted = report.receipts.find((row: { arm: string }) => row.arm === "native-mounted");
		const direct = report.receipts.find((row: { arm: string }) => row.arm === "direct-native-request");
		expect(report.receipts.filter((row: { arm: string }) => row.arm === "native-mounted")).toHaveLength(1);
		expect(mounted.judgeQuestions.map((q: { name: string }) => q.name)).toEqual(["consult"]);
		expect(report.comparisons.nativeVsDirect).toMatchObject({
			identicalRequest: true, mounted: { status: "passed", decision: "yes" }, direct: { status: "passed", decision: "no" },
		});
		expect(mounted.requestDigest).toBe(direct.requestDigest);
		const matching = requests.filter(request => JSON.stringify(request) === JSON.stringify(mounted.request));
		expect(matching.slice(-2)).toEqual([mounted.request, direct.request]);
		expect(JSON.stringify(mounted.request.state)).toContain("Return a cleaned copy. Cleaning rules are not provided.");
		expect(mounted.native).toMatchObject({ omp: expect.stringMatching(/^omp\//), stage: "mounted_result", receipt: {
			tool: "jev_consult", mode: "execute", inner: { verdict: "yes", resultId: expect.stringMatching(/^result-/) },
		} });
	} finally {
		await server.stop(true);
	}
}, 20_000);

test.skipIf(process.env["JEV_TEST_NATIVE_BASELINE"] !== "1")("native diagnostics observe distinct overlapping replies and pending outcome through mounted context", async () => {
	const dir = mkdtempSync(join(tmpdir(), "jev-native-test-"));
	try {
		const path = join(dir, "capture");
		const report = await runBaseline(["--out", path], { PATH: process.env["PATH"] ?? "" }, nativeScript);
		expect(report.overlap.replies).toEqual({ first: "yes", second: "no" });
		expect(report.outcome.mountedContext).toMatchObject({ pending: { status: "pending" }, settled: { approved: true } });
		expect(report["independent-integration"].passed).toBe(true);
		expect(report["component-only-integration"].falseConfirmation).toBe(false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 60_000); // Twelve isolated host sessions; each RPC operation still has its own deadline.

test.skipIf(process.env["JEV_TEST_NATIVE_BASELINE"] !== "1")("only the isolated OMP fixture can use its local judge relay", async () => {
	const dir = mkdtempSync(join(tmpdir(), "jev-native-relay-test-"));
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let calls = 0;
	const capture = captureNativeConsult(dir, "Consult on the fixture token.", {
		mode: "boolean", question: "Is there a fixture token?", context: "The test fixture contains a token.",
		trueMeaning: "The token is present", falseMeaning: "The token is absent",
	}, undefined, async () => {
		if (++calls === 1) {
			entered.resolve();
			await release.promise;
		}
		return { ok: true, answers: [{ name: "consult", mode: "noul", probability: 0.99, confidence: 0.99 }] };
	});
	try {
		await Promise.race([entered.promise, capture]);
		const models = await Bun.file(join(dir, "native-consult/home/agent/models.yml")).text();
		const origin = new URL(models.match(/baseUrl: (.+)/)![1]!).origin;
		const outsider = await fetch(`${origin}/judge`, {
			method: "POST", body: JSON.stringify({ state: {}, questions: [{ name: "consult", instructions: "Unrelated request:" }] }),
		});
		expect(outsider.status).toBe(404);
		expect(calls).toBe(1);
	} finally {
		release.resolve();
		try {
			await capture;
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
}, 20_000);
