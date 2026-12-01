import { test } from "node:test";
import assert from "node:assert/strict";
import { MangaApp } from "../src/app.ts";
import { actionRegen, actionRegenQueue } from "../src/actions.ts";
import { MangaPipeline } from "../src/pipeline.ts";
import { makeTestProject, tempDir } from "./helpers.ts";

function fakeCtx(cwd: string) {
	return {
		cwd,
		hasUI: false,
		ui: {
			async select() {
				return undefined;
			},
			async confirm() {
				return true;
			},
			async input() {
				return undefined;
			},
			async editor() {
				return undefined;
			},
			notify() {},
			setStatus() {},
			setWidget() {},
		},
	};
}

async function waitFor(check: () => boolean, attempts = 200): Promise<void> {
	for (let i = 0; i < attempts; i++) {
		if (check()) return;
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 2));
	}
	throw new Error("等待队列处理超时");
}

test("regen enqueues a panel once and reports duplicate requests without starting a job", () => {
	const { cwd, store, config } = makeTestProject();
	const app = {
		agentDir: tempDir(),
		ensure: () => ({ store, config }),
		isBusy: () => true,
		busyMessage: () => "后台任务运行中",
		startJob() {
			throw new Error("busy queue must not start a job");
		},
		abortCurrent: () => false,
	};
	const ctx = fakeCtx(cwd);

	const first = actionRegen(ctx as never, app as never, "1/2", "更暗", true);
	assert.match(first, /已加入重画队列/);
	assert.match(first, /第 1\/1 位/);
	assert.deepEqual(
		store.regenQueue().map((entry) => ({ key: entry.key, note: entry.note, final: entry.final })),
		[{ key: "page-001/panel-02", note: "更暗", final: true }],
	);

	const duplicate = actionRegen(ctx as never, app as never, "page-001/panel-02");
	assert.match(duplicate, /已在重画队列中/);
	assert.match(duplicate, /未重复添加/);
	assert.equal(store.regenQueue().length, 1, "the same panel is not queued twice");

	actionRegen(ctx as never, app as never, "1/3");
	const listing = actionRegenQueue(ctx as never, app as never);
	assert.match(listing, /重画队列（2）/);
	assert.match(listing, /page-001\/panel-02/);
	assert.match(listing, /page-001\/panel-03/);
});

test("regen queue drains in FIFO order while duplicates are ignored", async () => {
	const { cwd } = makeTestProject();
	const app = new MangaApp(tempDir());
	const ctx = fakeCtx(cwd);
	const calls: Array<{ key: string; note?: string; final?: boolean }> = [];
	const original = MangaPipeline.prototype.regenerate;
	MangaPipeline.prototype.regenerate = async function (key, note, final) {
		calls.push({ key, note, final });
		await new Promise((resolvePromise) => setImmediate(resolvePromise));
	};
	try {
		const first = actionRegen(ctx as never, app, "1/2", "first");
		const second = actionRegen(ctx as never, app, "2/1", undefined, true);
		const duplicate = actionRegen(ctx as never, app, "page-001/panel-02");
		assert.match(first, /开始处理/);
		assert.match(second, /已加入重画队列/);
		assert.match(duplicate, /已在重画队列中/);

		await waitFor(() => calls.length === 2 && app.active?.regenQueue().length === 0);
		assert.deepEqual(calls, [
			{ key: "page-001/panel-02", note: "first", final: undefined },
			{ key: "page-002/panel-01", note: undefined, final: true },
		]);
	} finally {
		MangaPipeline.prototype.regenerate = original;
	}
});

test("queued regen starts automatically when another background job finishes", async () => {
	const { cwd } = makeTestProject();
	const app = new MangaApp(tempDir());
	const ctx = fakeCtx(cwd);
	const calls: string[] = [];
	const original = MangaPipeline.prototype.regenerate;
	MangaPipeline.prototype.regenerate = async function (key) {
		calls.push(key);
	};
	let release = () => {};
	try {
		app.startJob("其他任务", async () => {
			await new Promise<void>((resolvePromise) => {
				release = resolvePromise;
			});
		});
		const queued = actionRegen(ctx as never, app, "1/2");
		assert.match(queued, /当前任务结束后会自动按顺序继续重画/);
		assert.equal(calls.length, 0, "regen must wait for the running job");

		release();
		await waitFor(() => calls.length === 1 && !app.isBusy());
		assert.deepEqual(calls, ["page-001/panel-02"]);
	} finally {
		release();
		MangaPipeline.prototype.regenerate = original;
	}
});
