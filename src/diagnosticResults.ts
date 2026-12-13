import type { FactSource } from "./factCheck.js";
import { diagnosticKind, sha256, type DiagnosticKind } from "./state.js";
import { asRecord, type ToolOutcome } from "./types.js";

export interface LocalEvidenceFile {
	path: string;
	identity: string | null | undefined;
}

export type ObservedFactSource = FactSource & { localFile?: LocalEvidenceFile };

export interface EvidenceScope {
	objective: string;
	sources: Map<string, ObservedFactSource>;
}

export type VerifyObserved = (source: string, quote: string, whole?: boolean) => boolean;

export interface DiagnosticBinding {
	scope: EvidenceScope | undefined;
	objective: string | undefined;
	revision: number;
	work?: string;
	currentOutcomeId?: string | null;
	observations?: number;
	requirements?: string;
	plan?: string;
}

export interface PriorFact {
	verdict: string;
	confidence?: number;
}

interface DiagnosticResultSummary {
	id: string;
	tool: string;
	subject: string;
	revision: number;
	status: DiagnosticKind;
	applicability: "current" | "historical";
	sources: string[];
	reason?: string;
	prior: readonly string[];
}

export interface DiagnosticResults {
	begin(binding: DiagnosticBinding): {
		observe(source: string): FactSource | undefined;
		verify: VerifyObserved;
		priorFact(artifact: string, claim: string): PriorFact | undefined;
		priorConsultation(digest: string): { id: string; result: ToolOutcome } | undefined;
		issueBaseline(id: string, phase: "understand" | "develop", subject: string): { details: Record<string, unknown>; observations: number } | undefined;
		link(tool: "jev_requirements" | "jev_plan_review"): void;
		stillCurrent(active: DiagnosticBinding): boolean;
		record(tool: string, subject: string, input: unknown, result: ToolOutcome, active?: DiagnosticBinding): string;
	};
	list(binding: DiagnosticBinding): DiagnosticResultSummary[];
	read(id: string, binding: DiagnosticBinding): (DiagnosticResultSummary & { input: unknown; result: ToolOutcome }) | undefined;
}

interface DiagnosticResult {
	id: string;
	tool: string;
	subject: string;
	binding: DiagnosticBinding;
	sources: ReadonlyMap<string, string>;
	prior: readonly string[];
	input: unknown;
	result: ToolOutcome;
}

const digestCache = new WeakMap<FactSource, string>();
const digestOf = (source: FactSource | undefined): string => {
	if (source === undefined) return "absent";
	let digest = digestCache.get(source);
	if (digest === undefined) {
		digest = sha256(`${source.kind}\0${source.whole === true ? "whole" : "excerpt"}\0${source.text}`);
		digestCache.set(source, digest);
	}
	return digest;
};
const normalizeSpaces = (value: string): string => value.normalize("NFC").replace(/\s+/g, " ").trim();
const MAX_DIAGNOSTIC_RESULTS = 100;

export function createDiagnosticResults(): DiagnosticResults {
	const rows: DiagnosticResult[] = [];
	const byId = new Map<string, DiagnosticResult>();
	let nextId = 1;
	const sameScope = (row: DiagnosticResult, binding: DiagnosticBinding): boolean =>
		row.binding.scope === binding.scope && row.binding.objective === binding.objective;
	const sourcesCurrent = (row: DiagnosticResult, binding: DiagnosticBinding): boolean => {
		for (const [source, digest] of row.sources) if (digestOf(binding.scope?.sources.get(source)) !== digest) return false;
		return true;
	};
	const repeatedConsult = (row: DiagnosticResult): boolean => row.tool === "jev_consult" && row.result.details?.["repeated"] === true;
	const current = (row: DiagnosticResult, binding: DiagnosticBinding): boolean => {
		if (row.result.details?.["kind"] === "stale" || repeatedConsult(row) || !sameScope(row, binding)) return false;
		if (row.tool === "jev_consult" &&
			(row.binding.plan !== binding.plan || row.binding.requirements !== binding.requirements)) return false;
		if (row.tool === "jev_requirements" && row.result.details?.["approved"] === true) {
			if (row.binding.requirements !== binding.requirements) return false;
		} else if (row.tool === "jev_plan_review" && row.result.details?.["planDigest"] !== undefined) {
			if (row.binding.plan !== binding.plan || row.binding.requirements !== binding.requirements) return false;
		} else if (row.binding.work !== undefined ? row.binding.work !== binding.work
			: row.tool !== "jev_fact_check" && row.binding.revision !== binding.revision) return false;
		if (!sourcesCurrent(row, binding)) return false;
		return row.prior.every(id => {
			const input = byId.get(id);
			// Issue understanding and development are baselines, not proof of later implementation.
			if (input && row.tool === "jev_issue" && input.tool === row.tool && row.subject === input.subject) return sameScope(input, binding);
			return input !== undefined && current(input, binding);
		});
	};
	const keyOf = (row: DiagnosticResult): string => {
		const input = asRecord(row.input);
		if (row.tool === "jev_consult") return JSON.stringify([row.tool, row.subject, input]);
		return JSON.stringify([row.tool, row.subject, input?.["phase"] ?? input?.["action"] ?? input?.["aspect"], asRecord(input?.["part"])?.["index"]]);
	};
	const summary = (row: DiagnosticResult, binding: DiagnosticBinding): DiagnosticResultSummary => {
		const status = diagnosticKind(row.result);
		const superseded = row.tool === "jev_acceptance/outcome" && row.binding.work === binding.work &&
			binding.currentOutcomeId !== undefined && binding.currentOutcomeId !== row.id;
		const reason = superseded ? "A newer or pending outcome supersedes this attempt."
			: repeatedConsult(row) ? "No new consultation judgment was made."
			: !current(row, binding) ? "The objective, work revision, or a bound input is no longer current." : undefined;
		return { id: row.id, tool: row.tool, subject: row.subject, revision: row.binding.revision,
			status, applicability: reason === undefined ? "current" : "historical",
			sources: [...row.sources.keys()], prior: row.prior, reason };
	};
	return {
		begin(binding: DiagnosticBinding) {
			const sources = new Map<string, string>();
			const prior = new Set<string>();
			const observe = (source: string): FactSource | undefined => {
				const found = binding.scope?.sources.get(source);
				if (!sources.has(source)) sources.set(source, digestOf(found));
				return found;
			};
			const verify: VerifyObserved = (source, quote, whole) => {
				const observed = observe(source);
				if (observed === undefined) return false;
				if (whole) return observed.whole === true && observed.text === quote;
				return observed.text.includes(quote) || normalizeSpaces(observed.text).includes(normalizeSpaces(quote));
			};
			const priorFact = (artifact: string, claim: string): PriorFact | undefined => {
				const subject = sha256(artifact);
				for (let i = rows.length - 1; i >= 0; i -= 1) {
					const row = rows[i]!;
					if (row.tool !== "jev_fact_check" || row.subject !== subject || !current(row, binding)) continue;
					const entries = row.result.details?.["claims"];
					if (!Array.isArray(entries)) continue;
					const matches = entries.map(asRecord).filter(entry => entry?.["quote"] === claim || entry?.["statement"] === claim);
					if (matches.length === 0) continue;
					prior.add(row.id);
					const verdict = matches[0]?.["verdict"];
					return typeof verdict === "string" && matches.every(item => item?.["verdict"] === verdict)
						? { verdict, confidence: typeof matches[0]?.["confidence"] === "number" ? matches[0]["confidence"] : undefined }
						: { verdict: "unclear" };
				}
				return undefined;
			};
			return {
				observe, verify, priorFact,
				priorConsultation(digest) {
					const row = rows.findLast(entry => entry.tool === "jev_consult" &&
						asRecord(entry.result.details?.["submission"])?.["digest"] === digest && current(entry, binding));
					return row === undefined ? undefined : { id: row.id, result: row.result };
				},
				issueBaseline(id, phase, subject) {
					const row = byId.get(id);
					if (!row || row.tool !== "jev_issue" || row.subject !== subject || asRecord(row.input)?.["phase"] !== phase ||
						!sameScope(row, binding) || (phase === "understand" && !sourcesCurrent(row, binding))) return undefined;
					const details = row.result.details;
					if (!details) return undefined;
					const status = details["status"];
					if (phase === "understand" ? status !== "understood" && status !== "partially_understood" : status !== "development_ready") return undefined;
					prior.add(row.id);
					return { details, observations: row.binding.observations ?? 0 };
				},
				link(tool) {
					for (let i = rows.length - 1; i >= 0; i -= 1) {
						const row = rows[i]!;
						if (row.tool !== tool || !current(row, binding)) continue;
						if (tool === "jev_requirements" ? row.result.details?.["approved"] === true : row.result.details?.["planDigest"] === binding.plan && binding.plan !== undefined) {
							prior.add(row.id);
							break;
						}
					}
				},
				stillCurrent: (active: DiagnosticBinding): boolean => binding.scope === active.scope && binding.objective === active.objective &&
					binding.revision === active.revision && [...sources].every(([source, digest]) => digestOf(active.scope?.sources.get(source)) === digest),
				record(tool: string, subject: string, input: unknown, result: ToolOutcome, active = binding): string {
					const id = `result-${nextId++}`;
					const entry: DiagnosticResult = { id, tool, subject, binding: active, sources, prior: [...prior], input, result };
					rows.push(entry);
					byId.set(id, entry);
					if (rows.length > MAX_DIAGNOSTIC_RESULTS) {
						const evicted = rows.shift();
						if (evicted !== undefined) byId.delete(evicted.id);
					}
					return id;
				},
			};
		},
		list(binding: DiagnosticBinding) {
			const latest = new Map<string, DiagnosticResultSummary>();
			for (let i = rows.length - 1; i >= 0; i -= 1) {
				const row = rows[i]!;
				if (repeatedConsult(row)) continue;
				const key = keyOf(row);
				const previous = latest.get(key);
				if (previous?.applicability === "current") continue;
				const entry = summary(row, binding);
				if (previous === undefined || entry.applicability === "current") {
					latest.delete(key);
					latest.set(key, entry);
				}
			}
			return [...latest.values()];
		},
		read(id: string, binding: DiagnosticBinding) {
			const row = byId.get(id);
			return row === undefined ? undefined : { ...summary(row, binding), input: row.input, result: row.result };
		},
	};
}
