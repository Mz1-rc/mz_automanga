import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { nowIso, readJson, writeJsonAtomic } from "./paths.ts";
import type { ReviewIssue } from "./types.ts";

/** In-flight visual-review checkpoint, removed after a complete review. */
export const REVIEW_PROGRESS_FILE = "qa/review-progress.json";

export interface ReviewPendingRegeneration {
	/** page-001/panel-01 */
	key: string;
	/** Logical attempt number (1..MAX_REVIEW_REGENERATIONS). */
	attempt: number;
}

/**
 * Persisted review state. Reviewing many pages takes a long time, so a crash
 * or abort must not force the user to re-review every page from scratch.
 *
 * `activePages` are the pages being reviewed in the current round;
 * `reviewedPages` are those already finished in that round. During the
 * regeneration stage, `pendingRegens` lets a resumed run finish only the
 * panels that were not processed yet.
 */
export interface ReviewProgress {
	schemaVersion: 1;
	status: "running" | "completed";
	startedAt: string;
	updatedAt: string;
	/** Current round (1-based). */
	round: number;
	/** Highest round in which at least one page was actually reviewed. */
	rounds: number;
	stage: "review" | "regenerate";
	activePages: string[];
	reviewedPages: string[];
	/** Pages successfully regenerated during the current regeneration stage. */
	affectedPages: string[];
	pendingRegens: ReviewPendingRegeneration[];
	attempts: Record<string, number>;
	issues: ReviewIssue[];
	reviewed: string[];
	regenerated: string[];
}

export function reviewProgressPath(root: string): string {
	return join(root, REVIEW_PROGRESS_FILE);
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizePending(value: unknown): ReviewPendingRegeneration[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((item) => {
			if (!item || typeof item !== "object") return undefined;
			const entry = item as { key?: unknown; attempt?: unknown };
			const attempt = Number(entry.attempt);
			if (typeof entry.key !== "string" || !Number.isFinite(attempt) || attempt < 1) return undefined;
			return { key: entry.key, attempt: Math.floor(attempt) };
		})
		.filter((item): item is ReviewPendingRegeneration => Boolean(item));
}

function normalizeIssues(value: unknown): ReviewIssue[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(item): item is ReviewIssue => Boolean(item && typeof item === "object" && typeof (item as ReviewIssue).panel === "string"),
	);
}

function normalizeAttempts(value: unknown): Record<string, number> {
	if (!value || typeof value !== "object") return {};
	const out: Record<string, number> = {};
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		const attempt = Number(raw);
		if (Number.isFinite(attempt) && attempt > 0) out[key] = Math.floor(attempt);
	}
	return out;
}

/** Read only an unfinished review; completed/leftover files are ignored. */
export function readReviewProgress(root: string): ReviewProgress | undefined {
	const value = readJson<Partial<ReviewProgress>>(reviewProgressPath(root));
	if (!value || value.schemaVersion !== 1 || value.status !== "running") return undefined;
	const round = Math.max(1, Math.floor(Number(value.round) || 1));
	const rounds = Math.max(0, Math.floor(Number(value.rounds) || 0));
	return {
		schemaVersion: 1,
		status: "running",
		startedAt: typeof value.startedAt === "string" ? value.startedAt : nowIso(),
		updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso(),
		round,
		rounds: Math.min(rounds, round),
		stage: value.stage === "regenerate" ? "regenerate" : "review",
		activePages: stringArray(value.activePages),
		reviewedPages: stringArray(value.reviewedPages),
		affectedPages: stringArray(value.affectedPages),
		pendingRegens: normalizePending(value.pendingRegens),
		attempts: normalizeAttempts(value.attempts),
		issues: normalizeIssues(value.issues),
		reviewed: stringArray(value.reviewed),
		regenerated: stringArray(value.regenerated),
	};
}

export function writeReviewProgress(root: string, progress: ReviewProgress): void {
	progress.updatedAt = nowIso();
	writeJsonAtomic(reviewProgressPath(root), progress);
}

export function clearReviewProgress(root: string): void {
	try {
		unlinkSync(reviewProgressPath(root));
	} catch {
		// A missing checkpoint is already the desired state.
	}
}

/** Short human summary used by the resume prompt and notifications. */
export function describeReviewProgress(progress: ReviewProgress): string {
	const roundPages = Math.max(progress.activePages.length, progress.reviewedPages.length);
	const lines = [
		`- 中断时间：${progress.updatedAt}`,
		`- 进度：第 ${progress.round} 轮${progress.stage === "regenerate" ? "（重画问题格）" : ""}`,
	];
	if (progress.stage === "regenerate") {
		lines.push(`- 本轮审阅：${progress.reviewedPages.length}/${roundPages} 页已完成`);
		lines.push(`- 待重画：${progress.pendingRegens.length} 格`);
	} else {
		lines.push(`- 本轮审阅：${progress.reviewedPages.length}/${roundPages} 页已完成`);
	}
	lines.push(`- 累计：已审阅 ${progress.reviewed.length} 格，已重画 ${progress.regenerated.length} 格，记录问题 ${progress.issues.length} 个`);
	return lines.join("\n");
}
