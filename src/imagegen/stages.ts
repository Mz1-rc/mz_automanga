/**
 * Project-level image stages: character reference sheets, sequential panels and
 * single-panel regeneration.
 *
 * The module deliberately receives a small `ImageGenWorkspace` port instead of
 * `ProjectStore`, so it can be used from tests or another host without pulling
 * in state.ts, previews.ts or png-grayscale.ts.
 */
import { copyFileSync } from "node:fs";
import { extname } from "node:path";
import type { Bible, CastMember, MangaPage, Panel } from "../types.ts";
import { ImageGenError } from "./errors.ts";
import { buildReferences, panelCacheKey, panelRelPath, parsePanelKey } from "./references.ts";
import { enforceStyleNegative, enforceStylePrompt } from "./style.ts";
import type { ImageGenWorkspace, ImageGenerateResult, ImageStageOptions } from "./types.ts";

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function characterPrompt(workspace: ImageGenWorkspace, member: CastMember): string {
	if (member.refPrompt?.trim()) return member.refPrompt.trim();
	return workspace.readText(`characters/${member.id}/ref.prompt.txt`)?.trim() ?? "";
}

function characterRefMode(workspace: ImageGenWorkspace): "direct" | "restyle" | undefined {
	const text = workspace.readText("source/character-refs/manifest.json");
	if (!text) return undefined;
	try {
		const parsed = JSON.parse(text) as { mode?: unknown };
		if (parsed.mode === "direct" || parsed.mode === "restyle") return parsed.mode;
	} catch {
		// A broken manifest is treated as no user references.
	}
	return undefined;
}

function normalizeRef(rel: string): string {
	return rel.replaceAll("\\", "/").trim();
}

/**
 * Resolve the character sheets a panel must use before generation.
 *
 * `panel.refs` is the storyboard's declaration, while `bible.cast[].refSheet`
 * is the authoritative file for each character. Missing sheets are reported as
 * errors instead of being silently dropped, and character sheets are added even
 * when the storyboard forgot to list them.
 */
function resolvePanelRefs(
	workspace: ImageGenWorkspace,
	bible: Bible,
	panel: Panel,
): { rels: string[]; issues: string[] } {
	const issues = new Set<string>();
	const rels: string[] = [];
	const add = (rel: string) => {
		if (!rels.includes(rel)) rels.push(rel);
	};

	for (const raw of panel.refs ?? []) {
		const ref = normalizeRef(String(raw));
		if (!ref) continue;
		// Imported user refs live under source/character-refs/ but panels must
		// reference the final character sheet.
		if (!ref.startsWith("characters/")) continue;
		if (!workspace.imageExists(ref)) {
			issues.add(`参考图不存在: ${ref}`);
			continue;
		}
		add(ref);
	}

	for (const character of panel.characters ?? []) {
		const cast = bible.cast.find((member) => member.id === character.id);
		const rel = normalizeRef(cast?.refSheet || `characters/${character.id}/ref.png`);
		if (!workspace.imageExists(rel)) {
			issues.add(`角色 ${character.id} 的立绘不存在: ${rel}`);
			continue;
		}
		add(rel);
	}

	return { rels, issues: [...issues] };
}

export interface CharacterImagesResult {
	done: number;
	skipped: number;
	failed: number;
	/** One human-readable line per failed character (label + provider error). */
	failures: string[];
}

export async function generateCharacterImages(
	options: ImageStageOptions,
): Promise<CharacterImagesResult> {
	const { workspace, config, provider, signal } = options;
	const bible = workspace.readBible();
	if (!bible) throw new Error("bible.json 缺失，无法生成角色立绘");
	const style = workspace.style;
	let done = 0;
	let skipped = 0;
	let failed = 0;
	const failures: string[] = [];
	const fail = (label: string, error: unknown) => {
		failed++;
		const message = messageOf(error);
		failures.push(`${label}：${message}`);
		return message;
	};
	const cast = options.onlyId ? bible.cast.filter((member) => member.id === options.onlyId) : bible.cast;
	if (options.onlyId && cast.length === 0) throw new Error(`找不到角色: ${options.onlyId}`);
	const total = cast.length;
	const mode = characterRefMode(workspace);

	for (const [index, member] of cast.entries()) {
		if (signal?.aborted) throw new Error("已取消");
		const userRefs = (member.userRefs ?? []).filter((ref) => workspace.imageExists(ref));
		const directExt = mode === "direct" && userRefs[0] ? extname(userRefs[0]).toLowerCase() || ".png" : ".png";
		const rel = member.refSheet || `characters/${member.id}/ref${directExt}`;
		const label = member.name || member.id;
		options.onProgress?.({ kind: "char-start", label, index: index + 1, total });

		// Direct mode: use the user's image as-is, without calling the model.
		if (mode === "direct" && userRefs.length > 0) {
			try {
				const abs = workspace.prepareImage(rel, config.keepVersions);
				copyFileSync(workspace.imageAbsPath(userRefs[0]), abs);
				workspace.writeSourceUrl(rel, undefined);
				workspace.ensurePreview?.(rel);
				done++;
				options.onProgress?.({ kind: "char-done", label, index: index + 1, total });
			} catch (error) {
				const message = fail(label, error);
				options.onProgress?.({
					kind: "char-fail",
					label,
					index: index + 1,
					total,
					error: message,
				});
			}
			continue;
		}

		if (!options.force && workspace.imageExists(rel)) {
			skipped++;
			options.onProgress?.({ kind: "char-skip", label, index: index + 1, total });
			continue;
		}

		const prompt = characterPrompt(workspace, member);
		if (!prompt) {
			const message = fail(label, "缺少 refPrompt");
			options.onProgress?.({ kind: "char-fail", label, index: index + 1, total, error: message });
			continue;
		}
		try {
			const abs = workspace.prepareImage(rel, config.keepVersions);
			const refs = userRefs.length > 0 ? buildReferences(workspace, userRefs, config.maxRefs) : [];
			const basePrompt = refs.length
				? `Use the provided character reference image only for identity (face, hair, outfit, distinguishing features). Redraw this character as a neutral reference sheet and follow the requested art style. ${prompt}`
				: prompt;
			const result = await provider.generate({
				prompt: enforceStylePrompt(basePrompt, style),
				negative: enforceStyleNegative(undefined, style),
				size: config.draftSize,
				ratio: style.ratio,
				refs,
				outPath: abs,
				signal,
			});
			workspace.afterImageWritten(rel);
			workspace.writeSourceUrl(rel, result.sourceUrl);
			done++;
			options.onProgress?.({ kind: "char-done", label, index: index + 1, total });
		} catch (error) {
			if (error instanceof ImageGenError && (error.code === "auth" || error.code === "aborted")) throw error;
			const message = fail(label, error);
			options.onProgress?.({
				kind: "char-fail",
				label,
				index: index + 1,
				total,
				error: message,
			});
		}
	}
	workspace.refreshStats();
	return { done, skipped, failed, failures };
}

function previousPanelRel(workspace: ImageGenWorkspace, pageIndex: number, panelIndex: number): string | undefined {
	if (panelIndex > 1) return panelRelPath(pageIndex, panelIndex - 1);
	if (pageIndex > 1) {
		const previousPage = workspace.readPage(pageIndex - 1);
		const count = previousPage?.panels.length ?? 0;
		return count > 0 ? panelRelPath(pageIndex - 1, count) : undefined;
	}
	return undefined;
}

export async function generatePanelImages(
	options: ImageStageOptions,
): Promise<{ done: number; skipped: number; failed: number; failures: string[] }> {
	const { workspace, config, provider, signal } = options;
	const bible = workspace.readBible();
	if (!bible) throw new Error("bible.json 缺失，无法生成画面");
	const pages = workspace.listPageKeys();
	const allPanels: Array<{ page: MangaPage; panel: Panel; panelIndex: number }> = [];
	for (const key of pages) {
		const page = workspace.readPageByKey(key);
		if (!page) continue;
		page.panels.forEach((panel, panelIndex) => allPanels.push({ page, panel, panelIndex }));
	}
	const total = allPanels.length;
	let done = 0;
	let skipped = 0;
	let failed = 0;
	const failures: string[] = [];
	const size = options.final ? config.finalSize : config.draftSize;

	for (const [index, item] of allPanels.entries()) {
		if (signal?.aborted) throw new Error("已取消");
		const { page, panel, panelIndex } = item;
		const pageIndex = page.index;
		const key = `${page.id}/${panel.id}`;
		const rel = panelRelPath(pageIndex, panelIndex + 1);
		const label = key;
		options.onProgress?.({ kind: "panel-start", label, index: index + 1, total });

		const rawPrompt = (panel.promptOverride?.trim() || panel.prompt?.trim() || "").trim();
		const prompt = enforceStylePrompt(rawPrompt, workspace.style);
		const negative = enforceStyleNegative(panel.negative, workspace.style);
		if (!rawPrompt) {
			panel.image = { ...(panel.image ?? { status: "pending" }), status: "failed", error: "缺少 prompt" };
			failed++;
			failures.push(key);
			workspace.writePage(page);
			workspace.touch();
			options.onProgress?.({ kind: "panel-fail", label, index: index + 1, total, error: "缺少 prompt" });
			continue;
		}

		const { rels: characterRefs, issues: refIssues } = resolvePanelRefs(workspace, bible, panel);
		if (refIssues.length > 0) {
			const error = refIssues.join("；");
			panel.image = { ...(panel.image ?? { status: "pending" }), status: "failed", error };
			failed++;
			failures.push(key);
			workspace.writePage(page);
			workspace.touch();
			options.onProgress?.({ kind: "panel-fail", label, index: index + 1, total, error });
			continue;
		}

		const refRels: string[] = [...characterRefs];
		if (config.usePreviousPanel && panel.continuityFrom !== null) {
			const continuity = panel.continuityFrom || previousPanelRel(workspace, pageIndex, panelIndex + 1);
			if (continuity) {
				const relFrom = continuity.includes("/")
					? panelRelPath(
							Number(continuity.split("/")[0].replace("page-", "")),
							Number(continuity.split("/")[1].replace("panel-", "")),
						)
					: undefined;
				if (relFrom && workspace.imageExists(relFrom) && !refRels.includes(relFrom)) refRels.push(relFrom);
			}
		}
		const refs = buildReferences(workspace, refRels, config.maxRefs);
		const cacheKey = panelCacheKey({
			prompt,
			negative,
			size,
			ratio: workspace.style.ratio,
			model: config.model,
			refs,
		});
		const existing = panel.image;
		if (!options.force && existing?.status === "done" && existing.cacheKey === cacheKey && workspace.imageExists(rel)) {
			skipped++;
			options.onProgress?.({ kind: "panel-skip", label, index: index + 1, total });
			continue;
		}

		try {
			const abs = workspace.prepareImage(rel, config.keepVersions);
			const result: ImageGenerateResult = await provider.generate({
				prompt,
				negative,
				size,
				ratio: workspace.style.ratio,
				refs,
				outPath: abs,
				signal,
			});
			workspace.afterImageWritten(rel);
			workspace.writeSourceUrl(rel, result.sourceUrl);
			panel.image = {
				status: "done",
				file: rel,
				sourceUrl: result.sourceUrl ?? null,
				cacheKey,
				size,
				ratio: workspace.style.ratio,
				width: result.width,
				height: result.height,
				attempts: result.attempts,
				generatedAt: new Date().toISOString(),
			};
			done++;
			options.onProgress?.({ kind: "panel-done", label, index: index + 1, total });
		} catch (error) {
			if (error instanceof ImageGenError && (error.code === "auth" || error.code === "aborted")) throw error;
			panel.image = {
				...(panel.image ?? { status: "pending" }),
				status: "failed",
				attempts: (panel.image?.attempts ?? 0) + 1,
				error: messageOf(error),
			};
			failed++;
			failures.push(key);
			options.onProgress?.({
				kind: "panel-fail",
				label,
				index: index + 1,
				total,
				error: messageOf(error),
			});
		}
		workspace.writePage(page);
		workspace.touch();
	}
	workspace.refreshStats();
	return { done, skipped, failed, failures };
}

export { parsePanelKey };

/** Generate exactly one panel (used by /manga regen). */
export async function regeneratePanel(
	options: ImageStageOptions & { key: string; note?: string; promptOverride?: string },
): Promise<ImageGenerateResult> {
	const { workspace, config, provider, signal } = options;
	const parsed = parsePanelKey(options.key);
	if (!parsed) throw new Error(`无效的格子: ${options.key}（应为 page-001/panel-01）`);
	const page = workspace.readPage(parsed.pageIndex);
	if (!page) throw new Error(`找不到页: ${options.key}`);
	const panel = page.panels[parsed.panelIndex - 1];
	if (!panel) throw new Error(`找不到格: ${options.key}`);
	if (options.promptOverride) panel.prompt = options.promptOverride;
	if (options.note?.trim()) panel.prompt = `${panel.prompt ?? ""}\n\nAdditional direction: ${options.note.trim()}`;
	const rawPrompt = (panel.prompt ?? "").trim();
	if (!rawPrompt) throw new Error(`格子 ${options.key} 缺少 prompt`);
	const prompt = enforceStylePrompt(rawPrompt, workspace.style);
	const negative = enforceStyleNegative(panel.negative, workspace.style);
	const bible = workspace.readBible();
	if (!bible) throw new Error("bible.json 缺失");
	const resolved = resolvePanelRefs(workspace, bible, panel);
	if (resolved.issues.length > 0) throw new Error(resolved.issues.join("；"));
	const refRels: string[] = [...resolved.rels];
	const refs = buildReferences(workspace, refRels, config.maxRefs);
	const rel = panelRelPath(parsed.pageIndex, parsed.panelIndex);
	const abs = workspace.prepareImage(rel, config.keepVersions);
	const size = options.final ? config.finalSize : config.draftSize;
	const result = await provider.generate({
		prompt,
		negative,
		size,
		ratio: workspace.style.ratio,
		refs,
		outPath: abs,
		signal,
	});
	workspace.afterImageWritten(rel);
	workspace.writeSourceUrl(rel, result.sourceUrl);
	panel.image = {
		status: "done",
		file: rel,
		sourceUrl: result.sourceUrl ?? null,
		cacheKey: panelCacheKey({
			prompt,
			negative,
			size,
			ratio: workspace.style.ratio,
			model: config.model,
			refs,
		}),
		size,
		ratio: workspace.style.ratio,
		width: result.width,
		height: result.height,
		attempts: result.attempts,
		generatedAt: new Date().toISOString(),
	};
	workspace.writePage(page);
	workspace.refreshStats();
	return result;
}
