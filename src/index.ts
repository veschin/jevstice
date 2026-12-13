/**
 * Ordinary Jevstice entry point; optional autonomy has its own explicit entry.
 *
 * Load manifest (integrator-owned package.json): `{ "omp": { "extensions": ["src/index.ts"] } }`.
 * An installed checkout loads in ordinary sessions; `omp --no-extensions -e <path>` loads this
 * checkout explicitly without changing the installation.
 *
 * With no key configured the extension still loads; every submission then fails closed (an unusable
 * answer is never an approval). The key is resolved lazily and only ever handed to the judge client.
 */
import { memoizedApiKeyResolver } from "./apikey.js";
import { loadJevConfig } from "./config.js";
import { createContextArchive } from "./context.js";
import { createJevController, type PiApi, type SchemaBuilder } from "./controller.js";
import { createTypeSafeJudge } from "./judge.js";
import { POLICY } from "./types.js";

/** The host surface the factory reads: the extension API plus the injected schema builder. */
interface ExtensionHost extends PiApi {
	zod: SchemaBuilder;
}

/** Build the factory omp calls with its ExtensionAPI. */
function createJevExtension(): (pi: ExtensionHost) => void {
	return pi => {
		const config = loadJevConfig({ cwd: process.cwd() });
		const resolveKey = memoizedApiKeyResolver(process.env);
		const judge = createTypeSafeJudge({ resolveKey, model: POLICY.defaultModel });
		// The host's `judge` role picks the model when it resolves one on the TypeSafe provider.
		const judgesByModel = new Map<string, ReturnType<typeof createTypeSafeJudge>>();
		const judgeForModel = (model: string) => {
			let cached = judgesByModel.get(model);
			if (cached === undefined) {
				cached = createTypeSafeJudge({ resolveKey, model });
				judgesByModel.set(model, cached);
			}
			return cached;
		};
		createJevController({ judge, judgeForModel, config, zod: pi.zod, context: createContextArchive(process.cwd()) }).register(pi);
	};
}

export default createJevExtension();
