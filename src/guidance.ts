/**
 * The one canonical tool catalog: registration reads it and the startup prompt is derived from it.
 *
 * Every entry carries the registered purpose, the guide to its accepted arguments (including the
 * optional fields its example does not show) and one call that is valid as written. A description
 * here is the only place a tool is documented, so a changed schema and a changed guide cannot drift
 * apart. The module imports schema types only; it never imports controller runtime.
 */
import type { SchemaBuilder } from "./controller.js";
import { EVIDENCE_KIND_VALUES } from "./types.js";

/** One registered tool, before its executor is attached. */
export interface ToolCatalogEntry {
	name: string;
	label: string;
	description: string;
	parameters: unknown;
	example: Record<string, unknown>;
}

const CONSULT_DESCRIPTION =
	"Ask one advisory question when the answer changes what you do. Modes: boolean (trueMeaning, falseMeaning), choice (2+ {label, meaning}), or score (2+ ordered criteria). Optional evidence: [{kind, quote, source?, sourceId?}]. Diagnostic only; never grants permission or blocks work.";

const TRIAGE_DESCRIPTION =
	"Register a development task's exact owner request once before planning. Arguments: request (exact owner words), topics? (narrow expertise areas), evidence?. Skip for read, search, or summary tasks. Records whether the deliverable is external-facing.";

const REAIM_DESCRIPTION =
	"Use only when the owner replaces the task direction (not for clarifications/follow-ups). Arguments: interjection (exact owner words), evidence (must include {kind: \"user\", quote: interjection, sourceId?}). Approval resets prior approvals.";

const SEARCH_DESCRIPTION =
	"Select the relevant search candidate or none_relevant. Arguments: query, candidates (2+ {title?, url?, evidence, reason}). Below-floor selections are unusable.";

const FACT_CHECK_DESCRIPTION =
	"Verify factual assertions in research or draft text against opened sources. Arguments: artifact (exact text), claims ([{statement, quote? (omit when statement is verbatim), evidence: [{source, quote}]}]). Cite exact read paths/URLs, git-rev://<rev>:<path>, bash commands, or 'owner'; empty evidence when unsupported, empty claims only when assertion-free. Advisory only.";

const REQUIREMENTS_DESCRIPTION =
	"Verify derived obligations against the captured owner objective (omit request in ordinary work). Arguments: items ([{text, source: short exact owner quote}]), candidateNeeds?, evidence?. Advisory only.";

const PLAN_REVIEW_DESCRIPTION =
	"Staged plan review: phase=outline (steps: [{id, summary, requirement}]), phase=detail (plan: local://..., topic or topics[] for batch review), then phase=finalize (plan). Requires evidence. Passing steps are retained; advisory only.";

const ACCEPTANCE_DESCRIPTION =
	"Use {\"aspect\":\"outcome\"} before reporting project work to check approved requirements/plan against observed code and execution (no claim or evidence needed). Optional business/architecture aspects require claim and code+execution evidence. Advisory only.";

const REVIEW_DESCRIPTION =
	"Developer review of a checkpoint, commit, or diff. Arguments: kind (checkpoint|commit|diff), target, claim, evidence (changed code + verification output). Advisory only; does not replace acceptance.";

const TEXT_REVIEW_DESCRIPTION =
	"Check exact prose against explicit rules. Arguments: text, rules ([{class, rule, scope?: text|fragment}]). Revise only returned violating fragments.";

const ANTI_SLOP_DESCRIPTION =
	"Check an external document, research output, or tracker issue before delivery. Arguments: artifact, language, register, purpose, audience, rules (use [] for built-in RU/EN checks), claims ([{id, text, kind: fact|hypothesis, evidence: [{kind, quote, source?, sourceClass}], falsifier?}]), inferences?, part? ({index, total, document?}). Returns matching RU/EN editing protocol on first use; advisory only.";

const CONTEXT_DESCRIPTION =
	"Inspect archived trusted sources and session diagnostic results. action=list shows sources, recent results, and latest finding; action=read fetches archived source by sourceId; action=result fetches a diagnostic result by ID. Cite archived text as {kind, quote, sourceId} (kind=user for owner).";

const COURSE_CHECK_DESCRIPTION =
	"Check whether current work follows the approved task and plan. Arguments: claim, nextAction?, evidence?. Requires an approved plan; advisory only.";

/** Build the complete catalog with the host's schema builder. */
export function createToolCatalog(z: SchemaBuilder): ToolCatalogEntry[] {
	const evidence = z.array(
		z.object({
			kind: z.enum(EVIDENCE_KIND_VALUES),
			quote: z.string(),
			source: z.string().optional(),
			sourceId: z.string().optional(),
		}),
	);
	return [
		{
			name: "jev_triage",
			label: "Jev triage",
			description: TRIAGE_DESCRIPTION,
			parameters: z.object({
				request: z.string(),
				topics: z.array(z.string()).optional(),
				evidence: evidence.optional(),
			}),
			example: {
				request: "Add a --dry-run flag to the export command and update its usage text.",
				topics: ["export CLI flag", "usage text"],
				evidence: [{ kind: "user", quote: "Add a --dry-run flag to the export command" }],
			},
		},
		{
			name: "jev_requirements",
			label: "Jev requirements",
			description: REQUIREMENTS_DESCRIPTION,
			parameters: z.object({
				request: z.string().optional(),
				items: z.array(z.object({ text: z.string(), source: z.string() })),
				candidateNeeds: z.array(z.string()).optional(),
				evidence: evidence.optional(),
			}),
			example: {
				request: "Add a --dry-run flag to the export command and update its usage text.",
				items: [
					{
						text: "The export command accepts --dry-run and reports what it would write without writing it.",
						source: "Add a --dry-run flag to the export command",
					},
					{
						text: "The command usage text documents --dry-run.",
						source: "update its usage text",
					},
				],
			},
		},
		{
			name: "jev_plan_review",
			label: "Jev plan review",
			description: PLAN_REVIEW_DESCRIPTION,
			parameters: z.object({
				phase: z.enum(["outline", "detail", "finalize"]),
				steps: z.array(z.object({ id: z.string(), summary: z.string(), requirement: z.string() })).optional(),
				plan: z.string().optional(),
				topic: z
					.object({
						id: z.string(),
						section: z.string(),
						paths: z.array(z.string()),
						requirement: z.string(),
					})
					.optional(),
				topics: z
					.array(
						z.object({
							id: z.string(),
							section: z.string(),
							paths: z.array(z.string()),
							requirement: z.string(),
						}),
					)
					.optional(),
				evidence,
			}),
			example: {
				phase: "outline",
				steps: [
					{
						id: "s1",
						summary: "Parse --dry-run in the export command and print the planned writes instead of writing.",
						requirement: "The export command accepts --dry-run and reports what it would write without writing it.",
					},
					{
						id: "s2",
						summary: "Document --dry-run in the command usage text.",
						requirement: "The command usage text documents --dry-run.",
					},
				],
				evidence: [{ kind: "user", quote: "Add a --dry-run flag to the export command" }],
			},
		},
		{
			name: "jev_consult",
			label: "Jev consult",
			description: CONSULT_DESCRIPTION,
			parameters: z.object({
				mode: z.enum(["choice", "score", "boolean"]),
				question: z.string(),
				context: z.string(),
				evidence: evidence.optional(),
				alternatives: z.array(z.object({ label: z.string(), meaning: z.string() })).optional(),
				criteria: z.array(z.string()).optional(),
				trueMeaning: z.string().optional(),
				falseMeaning: z.string().optional(),
			}),
			example: {
				mode: "choice",
				question: "Does the export command report planned writes on stdout or stderr?",
				context: "The existing reporter writes user-facing progress to stderr and machine output to stdout.",
				alternatives: [
					{ label: "stdout", meaning: "dry-run writes go to stdout with the other machine-readable output" },
					{ label: "stderr", meaning: "dry-run writes join the progress messages on stderr" },
				],
				evidence: [{ kind: "code", quote: "process.stderr.write(progress)", source: "src/report.ts" }],
			},
		},
		{
			name: "jev_context",
			label: "Jev context",
			description: CONTEXT_DESCRIPTION,
			parameters: z.object({
				action: z.enum(["list", "read", "result"]),
				sourceId: z.string().optional(),
			}),
			example: { action: "list" },
		},
		{
			name: "jev_course_check",
			label: "Jev course check",
			description: COURSE_CHECK_DESCRIPTION,
			parameters: z.object({
				claim: z.string(),
				nextAction: z.string().optional(),
				evidence: evidence.optional(),
			}),
			example: {
				claim: "The parser change adds --dry-run to the export command as planned.",
				nextAction: "Update the command usage text next.",
				evidence: [{ kind: "code", quote: "if (flags.dryRun) return reportPlannedWrites();", source: "src/export.ts" }],
			},
		},
		{
			name: "jev_acceptance",
			label: "Jev acceptance",
			description: ACCEPTANCE_DESCRIPTION,
			parameters: z.object({
				aspect: z.enum(["outcome", "business", "architecture"]),
				claim: z.string().optional(),
				evidence: evidence.optional(),
			}),
			example: {
				aspect: "business",
				claim: "The owner can run the export command with --dry-run and see the planned writes without any file being written.",
				evidence: [
					{ kind: "execution", quote: "bun test: 4 dry-run cases pass", source: "bun test" },
					{
						kind: "code",
						quote: "if (flags.dryRun) return reportPlannedWrites();",
						source: "src/export.ts",
					},
				],
			},
		},
		{
			name: "jev_review",
			label: "Jev developer review",
			description: REVIEW_DESCRIPTION,
			parameters: z.object({
				kind: z.enum(["checkpoint", "commit", "diff"]),
				target: z.string(),
				claim: z.string(),
				evidence,
			}),
			example: {
				kind: "diff",
				target: "src/export.ts",
				claim: "The export command returns planned writes under --dry-run instead of writing files.",
				evidence: [
					{ kind: "code", quote: "if (flags.dryRun) return reportPlannedWrites();", source: "src/export.ts" },
					{ kind: "execution", quote: "bun test: 4 pass", source: "bun test" },
				],
			},
		},
		{
			name: "jev_text_review",
			label: "Jev text review",
			description: TEXT_REVIEW_DESCRIPTION,
			parameters: z.object({
				text: z.string(),
				rules: z.array(z.object({ class: z.string(), rule: z.string(), scope: z.enum(["text", "fragment"]).optional() })),
			}),
			example: {
				text: "The export command now supports --dry-run. Use it to preview planned writes.",
				rules: [
					{
						class: "clarity",
						rule: "Each sentence must name its subject and use the active voice.",
						scope: "text",
					},
				],
			},
		},
		{
			name: "jev_anti_slop",
			label: "Jev anti-slop",
			description: ANTI_SLOP_DESCRIPTION,
			parameters: z.object({
				artifact: z.string(),
				language: z.string(),
				register: z.string(),
				purpose: z.string(),
				audience: z.string(),
				rules: z.array(
					z.object({
						class: z.string(),
						rule: z.string(),
						severity: z.enum(["blocker", "warning"]).optional(),
					}),
				),
				claims: z.array(
					z.object({
						id: z.string(),
						text: z.string(),
						kind: z.enum(["fact", "hypothesis"]),
						evidence: z.array(
							z.object({
								kind: z.enum(EVIDENCE_KIND_VALUES),
								quote: z.string(),
								source: z.string().optional(),
								sourceClass: z.enum([
									"primary",
									"official",
									"peer_reviewed",
									"reputable_secondary",
									"anonymous",
									"none",
								]),
							}),
						),
						falsifier: z.string().optional(),
					}),
				),
				inferences: z
					.array(
						z.object({
							id: z.string(),
							premises: z.array(z.string()),
							warrant: z.string(),
							conclusion: z.string(),
						}),
					)
					.optional(),
				part: z.object({ index: z.number(), total: z.number(), document: z.array(z.string()).optional() }).optional(),
			}),
			example: {
				artifact: "The export command supports --dry-run as of version 2.2.",
				language: "English",
				register: "technical release note",
				purpose: "announce the new flag",
				audience: "existing users of the export command",
				rules: [{ class: "accuracy", rule: "Every version or behavior claim carries its source." }],
				claims: [
					{
						id: "c1",
						text: "The export command supports --dry-run as of version 2.2.",
						kind: "fact",
						evidence: [
							{
								kind: "code",
								quote: "if (flags.dryRun) return reportPlannedWrites();",
								source: "src/export.ts",
								sourceClass: "primary",
							},
						],
					},
				],
			},
		},
		{
			name: "jev_reaim",
			label: "Jev re-aim",
			description: REAIM_DESCRIPTION,
			parameters: z.object({
				interjection: z.string(),
				evidence,
			}),
			example: {
				interjection: "Stop the export flag work and fix the login redirect instead.",
				evidence: [{ kind: "user", quote: "Stop the export flag work and fix the login redirect instead." }],
			},
		},
		{
			name: "jev_fact_check",
			label: "Jev fact-check",
			description: FACT_CHECK_DESCRIPTION,
			parameters: z.object({
				artifact: z.string(),
				claims: z.array(z.object({
					quote: z.string().optional(),
					statement: z.string(),
					evidence: z.array(z.object({ source: z.string(), quote: z.string() })),
				})),
			}),
			example: {
				artifact: "The survey included 72 respondents.",
				claims: [{
					quote: "The survey included 72 respondents.",
					statement: "The survey included 72 respondents.",
					evidence: [{ source: "survey/methods.md", quote: "Seventy-two participants submitted responses." }],
				}],
			},
		},
		{
			name: "jev_issue",
			label: "Jev issue",
			description: "Two-sided GitHub/GitLab issue workflow (prepare, verify, understand, develop, accept). Requires target {platform, host, destination}, title, body, and phase-specific readback/inventory/priorResult/fields/segments/steps. Advisory only; never publishes or modifies issues.",
			parameters: z.object({
				phase: z.enum(["prepare", "verify", "understand", "develop", "accept"]),
				target: z.object({ platform: z.enum(["github", "gitlab"]), host: z.string(), destination: z.string() }),
				title: z.string(),
				body: z.string(),
				inventory: z.object({ source: z.string(), quote: z.string() }).optional(),
				readback: z.object({ source: z.string(), quote: z.string().optional() }).optional(),
				priorResult: z.string().optional(),
				fields: z.array(z.object({
					kind: z.enum(["observation", "expected", "reproduction", "hypothesis", "remedy"]),
					quote: z.string(),
					evidence: z.array(z.object({ source: z.string(), quote: z.string() })).optional(),
				})).optional(),
				segments: z.array(z.object({
					kind: z.enum(["observation", "expected", "reproduction", "hypothesis", "remedy", "acceptance"]),
					quote: z.string(),
					disposition: z.enum(["accept", "narrow", "already_satisfied", "disagree", "unresolved"]),
					basis: z.string(),
					scope: z.string().optional(),
					origin: z.object({ source: z.string(), quote: z.string() }).optional(),
					evidence: z.array(z.object({ source: z.string(), quote: z.string() })).optional(),
				})).optional(),
				steps: z.array(z.object({
					segment: z.string(),
					change: z.string(),
					command: z.string(),
					expected: z.string(),
					rejects: z.string(),
					evidence: z.array(z.object({ source: z.string(), quote: z.string() })).optional(),
				})).optional(),
			}),
			example: {
				phase: "verify",
				target: { platform: "github", host: "github.com", destination: "acme/export" },
				title: "Dry-run writes files",
				body: "Running `export --dry-run` created an output file.",
				readback: { source: "gh api --hostname github.com repos/acme/export/issues/12" },
			},
		},
		{
			name: "jev_todo",
			label: "Jev TODO",
			description: "Project backlog diagnostic (action: review|resume|cleanup) over a jev-todo-v1 JSON/Markdown file read via native read tool. Pass {action, source, threshold?, artifact?}; uses observed bytes without writing files. Advisory only.",
			parameters: z.object({
				action: z.enum(["review", "resume", "cleanup"]),
				source: z.string(),
				artifact: z.string().optional(),
				threshold: z.number().optional(),
			}),
			example: {
				action: "resume",
				source: "TODO.md:raw",
			},
		},
		{
			name: "jev_search_relevance",
			label: "Jev search relevance",
			description: SEARCH_DESCRIPTION,
			parameters: z.object({
				query: z.string(),
				candidates: z.array(
					z.object({
						title: z.string().optional(),
						url: z.string().optional(),
						evidence: z.string(),
						reason: z.string(),
					}),
				),
			}),
			example: {
				query: "Does Node report planned writes on stdout or stderr by convention?",
				candidates: [
					{
						title: "Node.js process documentation",
						url: "https://nodejs.org/api/process.html",
						evidence: "process.stdout and process.stderr are separate writable streams.",
						reason: "Confirms the two streams exist but not which one a dry run should use.",
					},
					{
						title: "POSIX utility conventions",
						url: "https://pubs.opengroup.org/onlinepubs/9699919799/basedefs/V1_chap12.html",
						evidence: "Diagnostic output is written to standard error.",
						reason: "Answers the convention question for machine-readable versus diagnostic output.",
					},
				],
			},
		},
	];
}

/**
 * The startup documentation of the same entries. Registration and this text read one array, so a
 * registered tool can never be missing here or described with a stale schema.
 */
export function toolInstructions(catalog: readonly ToolCatalogEntry[]): string {
	const sections = catalog.map(entry =>
		[
			`### \`${entry.name}\` - ${entry.label}`,
			"",
			entry.description,
			"Call this tool directly with the JSON arguments below.",
			"",
			"```json",
			JSON.stringify(entry.example, null, 2),
			"```",
		].join("\n"),
	);
	return [
		"## Owner mode precedence",
		"",
		"`/jev off`, `/jev on` and the other `/jev...` commands are native owner commands, not tools: no model text and no tool argument can invoke them or switch modes. An owner `/jev off` suspends this entire manual and catalog for the session until `/jev on`, and `/jev on` starts a fresh workflow without restoring earlier approvals or findings. Treat the addon's steering message as the current mode; cached instructions here never outrank it.",
		"",
		"## Tool catalog",
		"",
		"Every registered Jev tool is below with its purpose, the guide to its accepted arguments and one call that is valid as written. Optional fields are named in the argument guide; the example shows the common shape. Required fields are never omitted, and a tool is never called to discover its parameters.",
		"",
		...sections,
	].join("\n");
}
