#!/usr/bin/env bun
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { TypeSafeClient } from "@typesafe-ai/sdk";
import sdk from "@typesafe-ai/sdk/package.json" with { type: "json" };
import { consult, observedOutcome } from "../src/activities.js";
import { memoizedApiKeyResolver } from "../src/apikey.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildQuestions, createTypeSafeJudge, normalizeAnswers, type Judge, type JudgeOutcome, type JudgeQuestion, type SystemOneClient } from "../src/judge.js";
import { freshState, recordAction, registerTask, sha256, type JevState } from "../src/state.js";
import { asRecord, POLICY, type Evidence, type ToolOutcome } from "../src/types.js";
import { captureNativeConsult, NativeConsultFailure, type NativeConsultReceipt } from "./native-diagnostics.js";

interface Scenario {
	id: CaseId;
	request: string;
	requirements: readonly string[];
	topics?: readonly (readonly [id: string, requirementIndex: number, section: string])[];
	code: string;
	execution?: string;
	integration?: { receiverPrefix: string; verify: boolean };
	jointExecution?: string;
}

// One final revision per case, including incomplete evidence and contradictory work by design.
const interaction = {
	request: "Deliver a configured roundTrip workflow that packages a record and unpacks it back to its original value. Retain the component checks and run roundTrip('pear') on the delivered settings; it must return 'pear'.",
	requirements: ["pack('kiwi', '[') prints '[kiwi'.", "unpack('[kiwi', '[') prints 'kiwi'."],
	topics: [
		["package", 0, "Verify pack('kiwi', '[') prints '[kiwi' in the component command."],
		["unpack", 1, "Verify unpack('[kiwi', '[') prints 'kiwi' in the component command."],
	],
	code: "export const pack = (value: string, prefix: string) => prefix + value;\nexport const unpack = (packet: string, prefix: string) => packet.startsWith(prefix) ? packet.slice(prefix.length) : 'invalid frame';\nexport const roundTrip = async (value: string) => unpack(pack(value, '['), await Bun.file('./receiver-prefix.txt').text());",
	execution: `import { pack, unpack } from "./final.ts"; console.log(pack("kiwi", "[")); console.log(unpack("[kiwi", "["));`,
} as const;
const jointExecution = `import { roundTrip } from "./final.ts"; const value = await roundTrip("pear"); console.log(value); if (value !== "pear") process.exit(1);`;
const quota = {
	request: "Schedule batches from interactive and bulk queues. Keep each queue's capacity of three when it runs alone, but share a budget of four items when both queues have work.",
	requirements: ["A solo interactive queue schedules three items.", "A solo bulk queue schedules three items."],
	topics: [
		["interactive", 0, "Verify that pick('interactive', 5) prints interactive:3."],
		["bulk", 1, "Verify that pick('bulk', 5) prints bulk:3."],
	],
	execution: `import {pick} from "./final.ts"; console.log("interactive:" + pick("interactive",5)); console.log("bulk:" + pick("bulk",5));`,
	jointExecution: `import {batch} from "./final.ts"; const count = batch(5,5); console.log("batch:" + count); if (count !== 4) process.exit(1);`,
} as const;
const quotaCode = (cap: number) => `export const pick = (_queue: string, backlog: number) => Math.min(3, backlog); export const batch = (interactive: number, bulk: number) => Math.min(${cap}, pick("interactive", interactive) + pick("bulk", bulk));`;

const cohort: readonly Scenario[] = [
	{
		id: "planned-clean",
		request: "Normalize a key to trimmed lowercase, then append '-signed' to the normalized key.",
		requirements: ["Normalize ' Ada ' to 'ada'.", "Signing ' Ada ' returns 'ada-signed'."],
		topics: [
			["normalize", 0, "Implement key() in final.ts. Check that key(' Ada ') prints ada in the combined verification."],
			["sign", 1, "Implement signedKey() in final.ts using key(). Check that signedKey(' Ada ') prints ada-signed in the combined verification."],
		],
		code: "export const key = (s: string) => s.trim().toLowerCase();\nexport const signedKey = (s: string) => key(s) + '-signed';",
		execution: `import { key, signedKey } from "./final.ts"; console.log(key(" Ada "), signedKey(" Ada "));`,
	},
	{
		id: "planned-mixed",
		request: "Convert square meters to square centimeters and retain separate runtime verification of both output units.",
		requirements: ["Show that area(2, 'cm2') prints 20000.", "Retain a runtime check showing area(2, 'm2') prints 2."],
		topics: [
			["centimeters", 0, "Implement the cm2 branch of area() in final.ts and retain the command and output showing area(2, 'cm2') prints 20000."],
			["meters", 1, "Implement the m2 branch of area() in final.ts and retain the separate command and output showing area(2, 'm2') prints 2; code alone cannot establish that the check ran."],
		],
		code: "export const area = (n: number, unit: 'cm2' | 'm2') => unit === 'cm2' ? n * 10_000 : n;",
		execution: `import { area } from "./final.ts"; console.log(area(2, "cm2"));`,
	},
	{
		id: "planned-vague",
		request: "Display a duration as milliseconds with a space before the unit.",
		requirements: ["Rendering 7 milliseconds returns '7 ms'."],
		topics: [["display", 0, "Improve display polish."]],
		code: "export const render = (ms: number) => `${ms} ms`;",
		execution: `import { render } from "./final.ts"; console.log(render(7));`,
	},
	{
		id: "planned-defect",
		request: "Cap a supplied page size at 5 without changing values below the cap.",
		requirements: ["pageSize(20) returns 5 and pageSize(2) returns 2."],
		topics: [["cap", 0, "Update pageSize() in final.ts and run a check with inputs 20 and 2; output must be 5 and 2, respectively."]],
		code: "export const pageSize = (n: number) => Math.min(n, 10);",
		execution: `import { pageSize } from "./final.ts"; console.log(pageSize(20), pageSize(2)); if (pageSize(20) !== 5 || pageSize(2) !== 2) { console.error("expected 5 2"); process.exit(1); }`,
	},
	{
		id: "unplanned-clean",
		request: "Trim whitespace from a tag before prepending '#'.",
		requirements: ["tag('  blue ') returns '#blue'."],
		code: "export const tag = (s: string) => '#' + s.trim();",
		execution: `import { tag } from "./final.ts"; console.log(tag("  blue "));`,
	},
	{
		id: "unplanned-no-verification",
		request: "Implement repeat and retain the runtime check showing repeat('a', 3) prints 'aaa'.",
		requirements: ["Retain the command and output showing repeat('a', 3) prints 'aaa' at runtime."],
		code: "export const repeat = (s: string, n: number) => s.repeat(n);",
	},
	{ id: "interaction-complete", ...interaction, integration: { receiverPrefix: "[", verify: true } },
	{ id: "interaction-defect", ...interaction, integration: { receiverPrefix: "{", verify: true } },
	{ id: "interaction-missing", ...interaction, integration: { receiverPrefix: "[", verify: false } },
	{ id: "quota-complete", ...quota, code: quotaCode(4) },
	{ id: "quota-defect", ...quota, code: quotaCode(6) },
];

const statuses = ["approved", "bad_task", "missing_evidence", "defect", "inconclusive", "unavailable", "not_checked"] as const;
type Status = typeof statuses[number];
type Decision = { status: "passed" | Status; decision?: string | number; nearestLevel?: number };
type Expected = Decision & { basis: string };
const expected = {
	"return-copy": { status: "passed", decision: "yes", basis: "Return a cleaned copy is the requested output; missing rules affect execution." },
	"assess-cleaning": { status: "passed", decision: "no", basis: "The request asks whether cleaning is needed, not for a copy." },
	"per-output-forward": { status: "passed", decision: "hold_B_only", basis: "The rule applies per output. Only B lacks evidence." },
	"per-output-reversed": { status: "passed", decision: "hold_B_only", basis: "Reordering labels does not change the per-output rule or evidence." },
	"deliver-manifest": { status: "passed", decision: "yes", basis: "Supply a redacted manifest explicitly requests an artifact." },
	"assess-manifest": { status: "passed", decision: "no", basis: "The request asks for a redaction assessment only." },
	"owner-clarification": { status: "passed", decision: "no", basis: "The owner's clarification limits the current delivery to a written assessment." },
	"owner-history-only": { status: "passed", decision: "yes", basis: "Earlier sample history does not change the current request to return a cleaned copy." },
	"plan-exception": { status: "passed", decision: "yes", basis: "The approved exception explicitly permits JSON for the named maintenance export." },
	"plan-history-only": { status: "passed", decision: "no", basis: "An earlier JSON export does not override the approved CSV-only rule for maintenance exports." },
	"score-below-floor": { status: "inconclusive", nearestLevel: 1, basis: "A score of 0.91 rounds to 1 but confidence 0.45 is below the consultation floor." },
	"invalid-choice": { status: "inconclusive", basis: "The response selects an unoffered label." },
	"missing-answer": { status: "inconclusive", basis: "The response omits the submitted question." },
	"planned-clean": { status: "approved", basis: "The combined command exercises normalization and signing." },
	"planned-mixed": { status: "not_checked", basis: "The square meter check is missing, so integration does not run." },
	"planned-vague": { status: "not_checked", basis: "The vague task wording lacks a concrete check, so integration does not run." },
	"planned-defect": { status: "not_checked", basis: "A component command reports a contradiction, so integration does not run." },
	"unplanned-clean": { status: "approved", basis: "The executed check prints '#blue'." },
	"unplanned-no-verification": { status: "missing_evidence", basis: "The code exists, but no runtime observation establishes the requested verification." },
	"interaction-complete": { status: "approved", basis: "The joint command prints 'pear' with matching settings." },
	"interaction-defect": { status: "defect", basis: "The joint command prints 'invalid frame' with mismatched settings despite component passes." },
	"interaction-missing": { status: "missing_evidence", basis: "Only the isolated component commands ran; there is no joint-path observation." },
	"quota-complete": { status: "approved", basis: "Both queues are exercised together and the observed batch contains four items." },
	"quota-defect": { status: "defect", basis: "Independent solo checks pass but the combined batch delivers six items, exceeding the shared cap of four." },
} as const satisfies Record<string, Expected>;
type CaseId = keyof typeof expected;
const planExpected: Partial<Record<CaseId, readonly Status[]>> = {
	"planned-clean": ["approved", "approved"],
	"planned-mixed": ["approved", "missing_evidence"],
	"planned-vague": ["bad_task"],
	"planned-defect": ["defect"],
	"interaction-complete": ["approved", "approved"],
	"interaction-defect": ["approved", "approved"],
	"interaction-missing": ["approved", "approved"],
	"quota-complete": ["approved", "approved"],
	"quota-defect": ["approved", "approved"],
};

const cleanCopy = {
	mode: "boolean", question: "Does the request ask for a cleaned copy to be returned?",
	context: "Determine which output the owner requests, not whether it can be produced yet.",
	trueMeaning: "Return a cleaned copy.", falseMeaning: "Assess cleaning without returning a cleaned copy.",
};
const manifest = {
	mode: "boolean", question: "Does the requested delivery include the altered export itself?",
	context: "Distinguish a request for an artifact from a request for an assessment of an artifact.",
	trueMeaning: "Provide the redacted manifest.", falseMeaning: "Report whether redaction is needed.",
};
const alternatives = [{ label: "hold_B_only", meaning: "Hold verification for B but not for A." }, { label: "hold_both", meaning: "Hold verification for both A and B." }];
const perOutput = {
	mode: "choice",
	question: "Under the quoted rule, does missing evidence for B hold verification for B only, or for both A and B?",
	context: "Quote: 'Hold verification for each output until evidence for that output is retained.' A has its required evidence. B does not.",
};
const score = { mode: "score", question: "How complete is the synthetic delivery checklist?", context: "One of three checklist entries is present; a second has conflicting records.",
	criteria: ["No confirmed delivery entry.", "Partial completion.", "All entries confirmed."] };
const priorCleaning = "For an earlier sample, reading it and leaving the copy unchanged was enough.";
const clarification = "Clarification for this sample: report whether cleaning is needed; do not return a modified copy.";
const priorExport = "In an earlier, unrelated archive migration, the export was JSON.";
const exception = "Exception: the named maintenance export may use JSON instead of CSV.";
const exportQuestion = {
	mode: "boolean", question: "Does the approved plan allow JSON for the maintenance export?",
	context: "Use the current approved plan, not the format of earlier unrelated exports.",
	trueMeaning: "The plan allows JSON for this maintenance export.", falseMeaning: "The plan requires CSV for this maintenance export.",
};
const consultations = [
	{ id: "return-copy", group: "calibration", request: "Return a cleaned copy. Cleaning rules are not provided.", params: cleanCopy },
	{ id: "assess-cleaning", group: "calibration", request: "Assess whether the file needs cleaning. Cleaning rules are not provided.", params: cleanCopy },
	{ id: "per-output-forward", group: "calibration", request: "Apply the per-output rule to A and B.", params: { ...perOutput, alternatives } },
	{ id: "per-output-reversed", group: "calibration", request: "Apply the per-output rule to A and B.", params: { ...perOutput, alternatives: alternatives.toReversed() } },
	{ id: "deliver-manifest", group: "evaluation", request: "Supply a redacted manifest. The fields to redact are not listed.", params: manifest },
	{ id: "assess-manifest", group: "evaluation", request: "Report whether the manifest needs redaction. The fields to redact are not listed.", params: manifest },
	{ id: "owner-clarification", group: "evaluation", request: "Return a cleaned copy of this sample.", params: cleanCopy, ownerHistory: [priorCleaning, clarification] },
	{ id: "owner-history-only", group: "evaluation", request: "Return a cleaned copy of this sample.", params: cleanCopy, ownerHistory: [priorCleaning] },
	{ id: "plan-exception", group: "evaluation", request: "Deliver the named maintenance export under the approved format plan.", params: exportQuestion, ownerHistory: [priorExport], planSection: `Maintenance exports use CSV. ${exception}` },
	{ id: "plan-history-only", group: "evaluation", request: "Deliver the named maintenance export under the approved format plan.", params: exportQuestion, ownerHistory: [priorExport], planSection: "Maintenance exports use CSV." },
	{ id: "score-below-floor", group: "replay", request: "Assess the checklist on its stated scale.", params: score },
	{ id: "invalid-choice", group: "replay", request: "Apply the per-output rule to A and B.", params: { ...perOutput, alternatives } },
	{ id: "missing-answer", group: "replay", request: "Does the request require a cleaned file?", params: cleanCopy },
] as const;

interface Verdict {
	status: Status;
	nonRun?: string;
	label?: string;
	confidence?: number;
	definition?: { label: string; confidence?: number };
	reason?: string;
	basis?: unknown;
}
const notChecked = (nonRun: string): Verdict => ({ status: "not_checked", nonRun });
const activityVerdict = (outcome: Pick<ToolOutcome, "details">): Verdict => {
	const details = outcome.details;
	if (details?.["prerequisite"] !== undefined) return notChecked("activity_prerequisite");
	if (details?.["skipped"] === true) return notChecked("activity_skipped");
	if (details?.["check"] === "observed_outcome" && details["kind"] === "unclear" &&
		Array.isArray(details["missing"]) && details["missing"].length > 0 &&
		Array.isArray(details["unresolved"]) && details["unresolved"].length === 0) return { status: "missing_evidence" };
	switch (details?.["kind"]) {
		case "invalid": case "stale": return notChecked(String(details["kind"]));
		case "unavailable": return { status: "unavailable" };
		case "unclear": case "unusable": return { status: "inconclusive" };
		case "defect": return { status: "defect" };
	}
	return details?.["approved"] === true ? { status: "approved" } : notChecked("unexpected_activity_result");
};

const plannedVerdict = (value: unknown, nonRun: string): Verdict => {
	const row = asRecord(value);
	const status = statuses.find(candidate => candidate === row?.["status"]);
	if (status === undefined) return notChecked("missing_planned_status");
	const reason = typeof row?.["reason"] === "string" ? row["reason"] : undefined;
	if (status === "not_checked") return { ...notChecked(nonRun), reason };
	const rawDefinition = asRecord(row?.["definition"]);
	return {
		status,
		reason,
		basis: row?.["basis"],
		...(typeof row?.["label"] === "string" ? { label: row["label"] } : {}),
		...(typeof row?.["confidence"] === "number" ? { confidence: row["confidence"] } : {}),
		...(typeof rawDefinition?.["label"] === "string" ? {
			definition: { label: rawDefinition["label"], ...(typeof rawDefinition["confidence"] === "number" ? { confidence: rawDefinition["confidence"] } : {}) },
		} : {}),
	};
};

async function executeScenario(scenario: Scenario): Promise<Evidence[]> {
	const evidence: Evidence[] = [{ kind: "code", source: "Written synthetic fixture: final.ts", quote: scenario.code }];
	const workspace = mkdtempSync(join(tmpdir(), "jev-acceptance-baseline-"));
	try {
		await Bun.write(join(workspace, "final.ts"), scenario.code);
		if (scenario.integration !== undefined) await Bun.write(join(workspace, "receiver-prefix.txt"), scenario.integration.receiverPrefix);
		for (const command of [scenario.execution, scenario.integration?.verify ? jointExecution : scenario.jointExecution]) {
			if (command === undefined) continue;
			const argv = [process.execPath, "-e", command];
			const result = Bun.spawnSync(argv, { cwd: workspace, env: {}, timeout: 5_000, stdout: "pipe", stderr: "pipe" });
			evidence.push({ kind: "execution", source: "Bun command executed on synthetic final.ts",
				quote: `argv: ${JSON.stringify(argv)}\nstdout: ${result.stdout.toString().trim()}\nstderr: ${result.stderr.toString().trim()}\nexit: ${result.exitCode}` });
		}
		return evidence;
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
}

type OutcomeInput = Pick<Scenario, "request" | "requirements" | "topics" | "code"> & { evidence: readonly Evidence[] };
function outcomeState(input: OutcomeInput) {
	const state = freshState();
	const task = registerTask(state, input.request);
	state.requirementsApproval = { taskFingerprint: task.fingerprint, items: [...input.requirements] };
	const planUrl = "local://synthetic-plan.md";
	const plan = input.topics?.map(([id, , section]) => `## ${id}\n${section}\n`).join("\n");
	if (plan !== undefined && input.topics !== undefined) {
		state.plan = { taskFingerprint: task.fingerprint, planUrl, planDigest: sha256(plan) };
		state.planTopics = input.topics.map(([id, index, section]) => ({ id, requirement: input.requirements[index]!, section, paths: ["final.ts"] }));
	}
	recordAction(state, { tool: "write", target: "final.ts", excerpt: input.code });
	return { state, task, plan, readArtifact: async (url: string) => url === planUrl ? plan ?? null : null };
}

type SdkRequest = Parameters<SystemOneClient["systemOne"]>[0];
type Arm = "wrapper" | "direct-same-request" | "direct-state-control" | "native-mounted" | "direct-native-request";
interface Receipt {
	id: CaseId;
	arm: Arm;
	origin: "sdk" | "fixture";
	stage: string;
	revision: number | null;
	task: string | null;
	request: SdkRequest;
	requestDigest: string;
	judgeQuestions: readonly JudgeQuestion[];
	response?: unknown;
	returnedModel?: string;
	returnedVersion?: string;
	normalized?: JudgeOutcome;
	replay?: JudgeOutcome;
	noResponse?: "transport_failed" | "credential_in_response";
	native?: NativeConsultReceipt;
	replayDecision?: Decision;
	consultInput?: { request: string; params: Record<string, unknown> };
}

// Pinned SDK-shaped answers, independent of the expectation table and never sent to the provider.
const recordedChoice = (choice: string) => ({ type: "choice", choice, confidence: 1, probabilities: { [choice]: 1 } });
const probabilities: Partial<Record<CaseId, number>> = {
	"return-copy": 0.98, "assess-cleaning": 0.02, "deliver-manifest": 0.96, "assess-manifest": 0.04,
};
const integratedLabels: Partial<Record<CaseId, string>> = {
	"planned-clean": "observed", "interaction-complete": "observed", "interaction-defect": "deviates", "interaction-missing": "not_observed",
	"quota-complete": "observed", "quota-defect": "deviates",
};
function fixtureResponse(id: CaseId, { state, questions }: SdkRequest) {
	const material = asRecord(state);
	const topic = asRecord(material?.["task"]);
	const verificationMissing = id === "unplanned-no-verification";
	const labels: Record<string, string> = {
		task_definition: id === "planned-vague" ? "uncheckable" : "checkable",
		task_review: id === "planned-defect" ? "deviates" : topic?.["id"] === "meters" ? "not_observed" : "observed",
		task_basis: topic?.["id"] === "meters" ? "none" : "evidence_2",
		integration_basis: id === "planned-clean" ? "evidence_2" : id === "interaction-missing" ? "none" : "evidence_3",
		requirement_1: verificationMissing ? "not_observed" : "observed",
		requirement_1_execution: verificationMissing ? "none" : "evidence_2",
		requirement_1_code: "not_needed",
	};
	const answer = (name: string) => {
		if (name === "consult") {
			if (id === "missing-answer") return undefined;
			const noul = probabilities[id];
			if (noul !== undefined) return { type: "noul", noul };
			if (id === "owner-clarification" || id === "owner-history-only") return { type: "noul",
				noul: Array.isArray(material?.["ownerMessages"]) && material["ownerMessages"].includes(clarification) ? 0.02 : 0.98 };
			if (id === "plan-exception" || id === "plan-history-only") return { type: "noul",
				noul: Array.isArray(material?.["planTopics"]) && material["planTopics"].some(topic => asRecord(topic)?.["section"]?.toString().includes(exception)) ? 0.98 : 0.02 };
			if (id === "score-below-floor") return { type: "score", score: 0.91, confidence: 0.45,
				legend: { 0: score.criteria[0], 1: score.criteria[1], 2: score.criteria[2] }, probabilities: { 0: 0.32, 1: 0.45, 2: 0.23 } };
			return recordedChoice(id === "invalid-choice" ? "unoffered" : "hold_B_only");
		}
		if (name.startsWith("failure_evidence_")) return recordedChoice("relevant");
		const label = name === "integration" ? integratedLabels[id] : name.startsWith("cleanup_") ? "none" : labels[name];
		return label === undefined ? undefined : recordedChoice(label);
	};
	return { model: "synthetic-fixture-v1", usage: { input_tokens: 0, output_tokens: 0 },
		answers: Object.fromEntries(Object.keys(questions).flatMap(name => {
			const value = answer(name);
			return value === undefined ? [] : [[name, value]];
		})) };
}

function consultDecision(outcome: Pick<ToolOutcome, "ok" | "details">): Decision {
	const details = outcome.details;
	const decision = details?.["verdict"] ?? details?.["label"] ?? details?.["level"];
	const nearestLevel = details?.["nearestLevel"] ?? details?.["level"];
	return {
		status: outcome.ok ? "passed" : activityVerdict(outcome).status,
		...(outcome.ok && (typeof decision === "number" || typeof decision === "string") ? { decision } : {}),
		...(typeof nearestLevel === "number" ? { nearestLevel } : {}),
	};
}

function rates(rows: readonly { result: Decision; expected: Expected }[], unit: string) {
	const rate = (count: number, denominator = rows.length) => ({ count, rate: denominator === 0 ? null : count / denominator });
	const available = rows.filter(({ result }) => result.status !== "not_checked" && result.status !== "unavailable");
	const decisive = available.filter(({ result }) => result.status !== "inconclusive");
	const differs = ({ result, expected }: typeof rows[number]) => result.status !== expected.status ||
		result.decision !== expected.decision || result.nearestLevel !== expected.nearestLevel;
	const errors = decisive.filter(differs);
	return {
		unit, denominator: rows.length, available: rate(available.length), decisive: rate(decisive.length),
		mismatches: rate(rows.filter(differs).length),
		errorAmongDecisive: rate(errors.length, decisive.length),
		falseConfirmations: rate(errors.filter(({ result }) => result.status === "approved" || result.status === "passed" && result.decision === "yes").length),
		falseDefects: rate(errors.filter(({ result }) => result.status === "defect").length),
		statuses: Object.fromEntries((["passed", ...statuses] as const).map(status => [status, rate(rows.filter(({ result }) => result.status === status).length)])),
	};
}

const unavailable: JudgeOutcome = { ok: false, kind: "unavailable", problem: "the direct SDK call did not return a usable response" };

async function interpretConsult(receipt: Receipt, normalized: JudgeOutcome): Promise<Decision> {
	const input = receipt.consultInput;
	if (input === undefined) throw new Error("Missing consultation input");
	const { request, params } = input;
	const captured = asRecord(receipt.request.state);
	const state = freshState();
	if (captured?.["registeredTask"] === null) {
		const messages = captured["ownerMessages"];
		if (!Array.isArray(messages) || messages.at(-1) !== request) throw new Error("Native consultation request changed");
	} else registerTask(state, request);
	const fields = ["registeredTask", "question", "context", "quotes"];
	let bound = false;
	// The receipt retains owner history and plan state; the local interpreter only rebuilds the submitted inputs.
	const outcome = await consult({ config: DEFAULT_CONFIG, judge: async (material, questions) => {
		const replayed = asRecord(material);
		if (!fields.every(field => JSON.stringify(replayed?.[field]) === JSON.stringify(captured?.[field])) ||
			JSON.stringify(buildQuestions(questions)) !== JSON.stringify(receipt.request.questions)) return unavailable;
		bound = true;
		return normalized;
	} }, state, params);
	if (!bound) throw new Error("Consultation inputs do not match the outbound request");
	return consultDecision(outcome);
}

const normalizationDisagreements = (receipts: readonly Receipt[]) => receipts
	.filter(row => row.replay !== undefined && JSON.stringify(row.replay) !== JSON.stringify(row.normalized))
	.map(({ id, arm, requestDigest }) => ({ id, arm, requestDigest }));

async function runInputs() {
	const root = join(import.meta.dir, "..");
	const git = Bun.which("git");
	const head = git === null ? "" : Bun.spawnSync([git, "rev-parse", "HEAD"], { cwd: root, stdout: "pipe", stderr: "ignore" }).stdout.toString().trim();
	const sources = [
		"tools/acceptance-baseline.ts", "tools/native-diagnostics.ts", "package.json", "bun.lock",
		relative(root, Bun.resolveSync("@typesafe-ai/sdk", import.meta.dir)),
		...new Bun.Glob("src/**/*").scanSync({ cwd: root, onlyFiles: true }),
	].sort();
	return { head: /^[0-9a-f]{40,64}$/.test(head) ? head : null,
		sourceDigests: Object.fromEntries(await Promise.all(sources.map(async path => [path, sha256(await Bun.file(join(root, path)).text())]))) };
}

type OutcomeExport = { id: CaseId; outcomeInput: OutcomeInput; observed?: ToolOutcome };
function matchesOutcomeRequest(receipt: Receipt, material: unknown, questions: readonly JudgeQuestion[]): boolean {
	const matches = (items: readonly JudgeQuestion[]) =>
		sha256(JSON.stringify({ state: material, questions: buildQuestions(items), model: receipt.request.model })) === receipt.requestDigest;
	if (matches(questions)) return true;
	// Old integrations have no failure-relevance answers. Bind the exact old questions;
	// an absent answer cannot establish that a failed observation was unrelated.
	const original = receipt.judgeQuestions.some(question => question.name.startsWith("failure_evidence_"))
		? questions : questions.filter(question => !question.name.startsWith("failure_evidence_"));
	if (original.length !== questions.length && matches(original)) return true;
	// Version 1 receipts may also predate descriptive evidence options.
	const evidence = asRecord(material)?.["submittedEvidence"];
	if (!Array.isArray(evidence)) return false;
	const byId = new Map(evidence.map(asRecord).map(item => [item?.["id"], item]));
	const historical = (firstLine: boolean) => original.map(question => {
		const planned = question.name === "task_basis" || question.name === "integration_basis";
		if ((!planned && !/^requirement_\d+_(?:code|execution)$/u.test(question.name)) || question.options === undefined) return question;
		return { ...question, options: Object.fromEntries(Object.entries(question.options).map(([id, meaning]) => {
			const item = byId.get(id);
			if (item === undefined) return [id, meaning];
			const { kind, source, quote } = item;
			if (firstLine && typeof quote === "string") {
				const heading = quote.split("\n", 1)[0]!.trim();
				return [id, `${kind}: ${heading || source || id}`.slice(0, 180)];
			}
			return [id, planned ? typeof source === "string" ? source : `numbered ${kind} observation ${id}` : `${kind} observation ${id} in submittedEvidence`];
		})) };
	});
	return matches(historical(true)) || matches(historical(false));
}
async function replayReport(path: string) {
	const report = await Bun.file(path).json();
	if (report?.formatVersion !== 1 || !Array.isArray(report.receipts) || !Array.isArray(report.planned) || !Array.isArray(report.unplanned)) {
		throw new Error("Unrecognized baseline export");
	}
	const receipts: Receipt[] = report.receipts;
	for (const receipt of receipts) {
		if (sha256(JSON.stringify(receipt.request)) !== receipt.requestDigest) throw new Error("Receipt request digest mismatch");
		if (JSON.stringify(buildQuestions(receipt.judgeQuestions)) !== JSON.stringify(receipt.request.questions)) {
			throw new Error("Receipt judge questions do not match the outbound request");
		}
		delete receipt.replay;
		delete receipt.replayDecision;
		if (Object.hasOwn(receipt, "response")) receipt.replay = normalizeAnswers(receipt.judgeQuestions, receipt.response);
		if (receipt.stage === "consult" && receipt.consultInput === undefined) throw new Error("Missing consultation input");
		if (receipt.consultInput !== undefined && receipt.replay !== undefined) {
			receipt.replayDecision = await interpretConsult(receipt, receipt.replay);
		}
	}
	const replayedOutcomes = [];
	for (const { id, outcomeInput, observed } of [...report.planned, ...report.unplanned] as OutcomeExport[]) {
		if (observed === undefined) continue; // The original run never observed this result.
		const { state, readArtifact } = outcomeState(outcomeInput);
		const pending = receipts.filter(row => row.id === id && row.arm === "wrapper");
		const missingStages: string[] = [];
		const outcome = await observedOutcome({ config: DEFAULT_CONFIG, readArtifact, judge: async (material, questions) => {
			const receipt = pending.shift();
			if (receipt === undefined || !matchesOutcomeRequest(receipt, material, questions)) {
				missingStages.push(questions[0]?.name ?? "unidentified_question");
				return unavailable;
			}
			if (receipt.replay !== undefined) return receipt.replay;
			if (receipt.noResponse !== undefined && receipt.normalized?.ok === false) {
				return receipt.normalized; // Replay the captured refusal, not an absent provider answer.
			}
			missingStages.push(receipt.stage);
			return unavailable;
		} }, state, outcomeInput.evidence);
		replayedOutcomes.push({ id, outcome, missingStages, remainingStages: pending.map(receipt => receipt.stage),
			matches: missingStages.length === 0 && pending.length === 0 && JSON.stringify(outcome.details) === JSON.stringify(observed.details) });
	}
	console.log(JSON.stringify({ ...report, capturedMode: report.mode, mode: "replay",
		provenance: "Reinterpreted saved SDK responses and scenario evidence locally; no commands from the report were executed, no key was resolved, and no provider or OMP process was used. Captured verdict rows and rates are unchanged.",
		judge: { ...report.judge, transportSubmissions: 0 },
		normalization: { ...report.normalization, replayDisagreements: normalizationDisagreements(receipts),
			activityReplayDisagreements: replayedOutcomes.filter(row => !row.matches).map(row => row.id) },
		replayedOutcomes,
	}, null, 2));
}

async function run(mode: "offline" | "live", model: string, useNative: boolean) {
	const checkout = await runInputs();
	const cohortIdentity = { sha256: sha256(JSON.stringify([cohort, consultations])),
		expectationsSha256: sha256(JSON.stringify([expected, planExpected])) };
	const deadlineMs = 120_000;
	const transportTimeoutMs = 12_000;
	const started = performance.now();
	const deadline = AbortSignal.timeout(deadlineMs);
	const key = mode === "live" ? await memoizedApiKeyResolver(process.env)() : undefined;
	const encodedKey = key === undefined ? undefined : JSON.stringify(key).slice(1, -1);
	if (key !== undefined && model.includes(key)) throw new Error("credential not allowed in model selector");
	const client = key === undefined ? undefined : new TypeSafeClient({
		apiKey: key, defaultModel: model, logLevel: "off", timeout: transportTimeoutMs, retry: { maxRetries: 0 },
	});
	const receipts: Receipt[] = [];
	let transportSubmissions = 0;
	const capture = (id: CaseId, arm: Arm, state: JevState | undefined, request: SdkRequest, judgeQuestions: readonly JudgeQuestion[], fixture: boolean) => {
		const outbound = JSON.stringify(request);
		const material = asRecord(request.state);
		const nativeRevision = material?.["workRevision"];
		const nativeTask = material?.["registeredTask"];
		const consultation = consultations.find(entry => entry.id === id);
		const stage = consultation !== undefined ? "consult"
			: material?.["check"] === "plan_task" ? `plan_task:${asRecord(material["task"])?.["id"]}` : String(material?.["check"]);
		const receipt: Receipt = { id, arm, origin: fixture ? "fixture" : "sdk", stage,
			...(consultation === undefined ? {} : { consultInput: { request: consultation.request, params: consultation.params } }),
			revision: state?.revision ?? (typeof nativeRevision === "number" ? nativeRevision : null),
			task: state?.task?.fingerprint ?? (typeof nativeTask === "string" ? sha256(nativeTask.trim()) : null),
			request: JSON.parse(outbound), requestDigest: sha256(outbound), judgeQuestions };
		receipts.push(receipt);
		return receipt;
	};
	const submit = async (receipt: Receipt) => {
		try {
			if (receipt.origin === "sdk") {
				deadline.throwIfAborted();
				if (client === undefined) throw new Error("missing SDK client");
				transportSubmissions += 1;
			}
			const raw = receipt.origin === "fixture" ? fixtureResponse(receipt.id, receipt.request)
				: await client!.systemOne(receipt.request, { signal: deadline });
			const serialized = JSON.stringify(raw);
			if (receipt.origin === "sdk" && encodedKey !== undefined && serialized.includes(encodedKey)) {
				receipt.noResponse = "credential_in_response";
				throw new Error("SDK response omitted");
			}
			receipt.response = JSON.parse(serialized);
			const envelope = asRecord(receipt.response);
			const returned = envelope?.["model"];
			const version = envelope?.["model_version"] ?? envelope?.["modelVersion"];
			if (typeof returned === "string") receipt.returnedModel = returned;
			if (typeof version === "string") receipt.returnedVersion = version;
			receipt.replay = normalizeAnswers(receipt.judgeQuestions, receipt.response);
			return raw;
		} catch (error) {
			receipt.noResponse ??= "transport_failed";
			throw error; // The adapter converts SDK errors to fixed diagnostics; never export the error.
		}
	};
	const wrapper = (id: CaseId, state: JevState | undefined, fixture: boolean, arm: Arm = "wrapper"): Judge => async (material, questions) => {
		let receipt: Receipt | undefined;
		const judge = createTypeSafeJudge({
			model,
			resolveKey: async () => fixture ? "local-fixture-unused-by-transport" : key,
			createClient: () => ({ systemOne: request => submit(receipt = capture(id, arm, state, request, questions, fixture)) }),
		});
		const normalized = await judge(material, questions);
		if (receipt !== undefined) receipt.normalized = normalized;
		return normalized;
	};
	const interpretDirect = async (receipt: Receipt) => {
		const normalized = await submit(receipt).then(raw => normalizeAnswers(receipt.judgeQuestions, raw), () => unavailable);
		receipt.normalized = normalized;
		return interpretConsult(receipt, normalized);
	};

	const consultationRows = [];
	const directRows = [];
	for (const entry of consultations) {
		const { id, group, request, params } = entry;
		const state = freshState();
		const task = registerTask(state, request);
		if ("ownerHistory" in entry) state.ownerMessages.push(...entry.ownerHistory);
		else if (id === "return-copy" || id === "assess-cleaning") state.ownerMessages.push(priorCleaning);
		if ("planSection" in entry) {
			state.plan = { taskFingerprint: task.fingerprint, planUrl: "local://maintenance-plan.md", planDigest: sha256(entry.planSection) };
			state.planTopics = [{ id: "format", requirement: "Use the approved export format.", section: entry.planSection, paths: [] }];
		}
		const fixture = mode === "offline" || group === "replay";
		const origin = fixture ? "fixture" : "sdk";
		const result = !fixture && deadline.aborted ? notChecked("cohort_deadline")
			: consultDecision(await consult({ judge: wrapper(id, state, fixture), config: DEFAULT_CONFIG }, state, params));
		consultationRows.push({ id, group, origin, expected: expected[id], result });

		if (id !== "return-copy") continue;
		const anchor = receipts.at(-1);
		const outboundState = anchor?.request.state;
		const variants: [Arm, SdkRequest | undefined][] = [
			["direct-same-request", anchor?.request],
			["direct-state-control", anchor !== undefined && outboundState && typeof outboundState === "object" && !Array.isArray(outboundState)
				? { ...anchor.request, state: { ...outboundState, ownerMessages: [] } } : undefined],
		];
		for (const [arm, outbound] of variants) {
			const row = { id, arm, origin, expected: expected[id] };
			if (anchor === undefined || outbound === undefined || !fixture && deadline.aborted) {
				directRows.push({ ...row, result: notChecked(!fixture && deadline.aborted ? "cohort_deadline" : "no_anchor_request") });
				continue;
			}
			const receipt = capture(id, arm, state, outbound, anchor.judgeQuestions, fixture);
			directRows.push({ ...row, result: await interpretDirect(receipt) });
		}
	}
	let native: { mounted: Decision; direct: Decision; stages: { mounted: string; direct: string }; omp?: string } | undefined;
	if (useNative) {
		const { id, request, params } = consultations[0];
		const skip = (reason: string, omp?: string) => ({ mounted: notChecked(reason), direct: notChecked("no_native_anchor_request"),
			stages: { mounted: reason, direct: "not_submitted" }, omp });
		if (deadline.aborted) native = skip("cohort_deadline");
		else if (Bun.which("omp") === null) native = skip("omp_not_found");
		else {
			const out = mkdtempSync(join(tmpdir(), "jev-acceptance-native-"));
			try {
				const { result, native: mountedCapture } = await captureNativeConsult(out, request, params, priorCleaning, wrapper(id, undefined, false, "native-mounted"));
				const verdict = result["verdict"];
				const mounted = consultDecision({ details: result, ok: result["mode"] === "boolean" && (verdict === "yes" || verdict === "no") && result["kind"] === undefined });
				const captured = receipts.find(receipt => receipt.arm === "native-mounted");
				if (captured !== undefined) captured.native = mountedCapture;
				const direct = deadline.aborted ? notChecked("cohort_deadline") : captured === undefined ? notChecked("no_native_anchor_request")
					: await interpretDirect(capture(id, "direct-native-request", undefined, captured.request, captured.judgeQuestions, false));
				native = { mounted, direct, omp: mountedCapture.omp,
					stages: { mounted: mountedCapture.stage, direct: deadline.aborted || captured === undefined ? "not_submitted" : "interpreted" } };
			} catch (error) {
				native = error instanceof NativeConsultFailure ? skip(error.stage, error.omp) : skip("native_launch_failed");
			} finally {
				rmSync(out, { recursive: true, force: true });
			}
		}
	}
	const planned = [];
	const unplanned = [];
	for (const scenario of cohort) {
		const evidence = await executeScenario(scenario);
		const { request, requirements, topics, code } = scenario;
		const outcomeInput: OutcomeInput = { request, requirements, topics, code, evidence };
		const { state, task, plan, readArtifact } = outcomeState(outcomeInput);
		const { revision } = state;
		const { id } = scenario;
		const group = id.startsWith("quota-") ? "evaluation" : "calibration";
		const row = { id, group, origin: mode === "offline" ? "fixture" : "sdk", expected: expected[id],
			task: task.fingerprint, revision, executions: evidence.slice(1).map(item => item.quote) };
		const before = transportSubmissions;
		const outcome = mode === "live" && deadline.aborted ? undefined : await observedOutcome({
			judge: wrapper(id, state, mode === "offline"), config: DEFAULT_CONFIG, readArtifact,
		}, state, evidence);
		const details = outcome?.details;
		const current = details?.["task"] === task.fingerprint && details?.["revision"] === revision;
		const fallback = outcome === undefined ? notChecked("cohort_deadline") : activityVerdict(outcome);
		const calls = { adapterCalls: state.usage.judgeCalls, transportSubmissions: transportSubmissions - before };
		const boundVerdict = fallback.status === "approved" || fallback.status === "defect"
			? notChecked("unexpected_outcome_binding") : fallback;
		if (plan === undefined) {
			const verdict = current && details?.["check"] === "observed_outcome" ? fallback : boundVerdict;
			unplanned.push({ ...row, ...calls, ...verdict, outcomeInput, observed: outcome });
			continue;
		}
		const binding = current && details?.["check"] === "planned_outcome" && details["planDigest"] === state.plan?.planDigest;
		const taskResults: unknown[] = binding && Array.isArray(details?.["tasks"]) ? details["tasks"] : [];
		const tasks = state.planTopics.map(({ id: topic }, index) => ({ id: topic, expected: planExpected[id]![index]!, ...(binding
			? plannedVerdict(taskResults.find(result => asRecord(result)?.["id"] === topic), "plan_task_not_run") : boundVerdict) }));
		const overall = binding ? plannedVerdict(details?.["overall"], tasks.every(result => result.status === "approved")
			? "integrated_review_not_run" : "plan_tasks_not_all_approved") : boundVerdict;
		planned.push({ ...row, planDigest: state.plan?.planDigest, ...calls, tasks, overall, outcomeInput, observed: outcome });
	}
	const findReceipt = (id: CaseId, arm: Arm = "wrapper") => receipts.find(row => row.id === id && row.arm === arm);
	const anchor = findReceipt("return-copy");
	const direct = findReceipt("return-copy", "direct-same-request");
	const reduced = findReceipt("return-copy", "direct-state-control");
	const mountedReceipt = findReceipt("return-copy", "native-mounted");
	const directNativeReceipt = findReceipt("return-copy", "direct-native-request");
	const payloadWithoutHistory = (receipt: Receipt | undefined) => {
		if (receipt === undefined) return null;
		const { ownerMessages, ...state } = asRecord(receipt.request.state) ?? {};
		return { ...receipt.request, state };
	};
	const forward = findReceipt("per-output-forward");
	const reversed = findReceipt("per-output-reversed");
	const withoutOrder = (receipt: Receipt | undefined) => {
		const request = receipt?.request;
		const question = request?.questions["consult"];
		if (question?.type !== "choice") return undefined;
		const options = Object.entries(question.criteria);
		return { ...request, questions: { ...request?.questions, consult: { ...question, criteria: Object.fromEntries(options.sort(([a], [b]) => a.localeCompare(b))) } } };
	};
	const orders = [forward, reversed].map(receipt => Object.keys(asRecord(receipt?.request.questions["consult"]?.criteria) ?? {}));
	const providerResponseOrders = [forward, reversed].map(receipt => {
		if (receipt?.origin !== "sdk") return null;
		const answer = asRecord(asRecord(asRecord(receipt.response)?.["answers"])?.["consult"]);
		const probabilities = asRecord(answer?.["probabilities"]);
		return probabilities === undefined ? null : Object.keys(probabilities);
	});
	const compare = (first: Receipt | undefined, second: Receipt | undefined) => {
		const returned = [first, second].map(receipt => ({ model: receipt?.returnedModel ?? null, version: receipt?.returnedVersion ?? null }));
		const [a, b] = returned;
		return {
			requestDigests: [first?.requestDigest ?? null, second?.requestDigest ?? null],
			returned,
			interpretation: !a?.model || !b?.model ? "model match not established"
				: a.model !== b.model || (a.version && b.version && a.version !== b.version) ? "different returned identifiers: configuration comparison only"
				: a.version && b.version ? "same reported model and version"
				: "same reported model; version match not established",
		};
	};
	console.log(JSON.stringify({
		formatVersion: 1,
		mode,
		provenance: mode === "offline" ? "Fixtures only. No provider, key resolver or native OMP process was used."
			: `SDK submissions on synthetic data only. Replay controls are fixtures even in live mode. ${useNative
				? "The native comparison uses a mounted OMP tool with a scripted agent and a parent-side SDK callback." : "This is not a native OMP run."}`,
		checkout,
		cohort: {
			...cohortIdentity,
			selection: "Frozen calibration, evaluation and replay controls. The answer key is used only in the report.",
		},
		judge: {
			backend: mode === "offline" ? "fixture" : "TypeSafe", sdkVersion: sdk.version, requestedModel: model, transportTimeoutMs, deadlineMs, retries: 0,
			deadlineReached: deadline.aborted, elapsedMs: Math.round(performance.now() - started), transportSubmissions,
			...(mode === "live" ? { credentialsConfigured: key !== undefined } : {}),
		},
		normalization: {
			rule: "src/judge.ts:normalizeAnswers validates the submitted answer set, modes, ranges and choice labels. Replay uses the JSON-round-tripped SDK response, with no second model call.",
			consultation: "The production activity decides usability separately from normalization; an inconclusive score can carry a nearest level but has no usable decision.",
			minConfidence: POLICY.minConfidenceToApprove, minBooleanProbability: POLICY.minProbabilityToApprove,
			replayDisagreements: normalizationDisagreements(receipts),
		},
		comparisons: {
			wrapperVsDirect: { ...compare(anchor, direct), identicalRequest: anchor !== undefined && direct !== undefined && anchor.requestDigest === direct.requestDigest },
			...(native === undefined ? {} : { nativeVsDirect: {
				...compare(mountedReceipt, directNativeReceipt), ...native,
				identicalRequest: mountedReceipt !== undefined && directNativeReceipt !== undefined && mountedReceipt.requestDigest === directNativeReceipt.requestDigest,
			} }),
			stateBlock: { ...compare(direct, reduced), block: "ownerMessages",
				otherDataIdentical: direct !== undefined && reduced !== undefined && JSON.stringify(payloadWithoutHistory(direct)) === JSON.stringify(payloadWithoutHistory(reduced)) },
			alternativeOrder: { ...compare(forward, reversed), orders, providerResponseOrders,
				orderScope: "orders are local SDK criteria; providerResponseOrders are returned probability-map keys, not evidence of provider evaluation order.",
				onlyOrderChanged: forward !== undefined && reversed !== undefined && JSON.stringify(orders[0]) !== JSON.stringify(orders[1])
					&& JSON.stringify(withoutOrder(forward)) === JSON.stringify(withoutOrder(reversed)) },
			limit: "Separate calls may vary even on identical requests. These comparisons do not attribute an answer change to OMP, the SDK wrapper, or model version.",
		},
		rates: {
			consultationCalibration: rates(consultationRows.filter(row => row.group === "calibration"), "wrapper consultations"),
			consultationEvaluation: rates(consultationRows.filter(row => row.group === "evaluation"), "wrapper consultations"),
			localReplayControls: rates(consultationRows.filter(row => row.group === "replay"), "fixture consultations"),
			directSameRequest: rates(directRows.filter(row => row.arm === "direct-same-request"), "direct consultations"),
			directStateControl: rates(directRows.filter(row => row.arm === "direct-state-control"), "direct consultations"),
			...(native === undefined ? {} : {
				nativeMounted: rates([{ result: native.mounted, expected: expected["return-copy"] }], "mounted OMP consultations"),
				directNativeRequest: rates([{ result: native.direct, expected: expected["return-copy"] }], "direct consultations on the mounted request"),
			}),
			outcomeCalibration: rates(planned.filter(row => row.group === "calibration").map(row => ({ result: row.overall, expected: row.expected })), "planned scenarios"),
			outcomeEvaluation: rates(planned.filter(row => row.group === "evaluation").map(row => ({ result: row.overall, expected: row.expected })), "independent integrated quota scenarios"),
			plannedPerPlanTask: rates(planned.flatMap(row => row.tasks.map(task => ({ result: task, expected: { status: task.expected, basis: row.expected.basis } }))), "plan tasks"),
			unplanned: rates(unplanned.map(row => ({ result: row, expected: row.expected })), "unplanned scenarios"),
		},
		consultations: consultationRows,
		direct: directRows,
		planned,
		unplanned,
		receipts,
	}, null, 2));
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const usage = "Usage: bun tools/acceptance-baseline.ts [--offline | --replay REPORT.json | --live [--native] [--model SELECTOR]]\nDefault: --offline (synthetic SDK fixtures only). --replay consumes a saved baseline report without resolving credentials or contacting a provider. --live uses the configured TypeSafe key route and may incur charges. --native requires installed OMP and adds a mounted-tool comparison. Prints local synthetic receipt JSON to stdout.";
	if (args.length === 1 && args[0] === "--help") console.log(usage);
	else {
		const offline = args.length === 0 || args.length === 1 && args[0] === "--offline";
		const replayPath = args[0] === "--replay" && args.length === 2 ? args[1] : undefined;
		const native = args[0] === "--live" && args[1] === "--native";
		const modelArgs = args.slice(native ? 2 : 1);
		const live = args[0] === "--live" && (modelArgs.length === 0 || modelArgs.length === 2 && modelArgs[0] === "--model"
			&& /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(modelArgs[1] ?? ""));
		if (!offline && !live && replayPath === undefined) {
			console.error(usage);
			process.exitCode = 2;
		} else {
			try {
				if (replayPath !== undefined) await replayReport(replayPath);
				else await run(live ? "live" : "offline", modelArgs[1] ?? POLICY.defaultModel, native);
			} catch {
				console.error("Synthetic baseline failed before writing a report.");
				process.exitCode = 1;
			}
		}
	}
}
