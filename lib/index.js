import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appendFile, copyFile, mkdir, open, readFile as readFile$1, readdir, realpath, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash, createHmac, randomUUID } from "node:crypto";
import * as zlib from "node:zlib";
import { inflateRawSync } from "node:zlib";
// src/intro.ts
/**
* 内置介绍页：固定在插件里，任何用户初始化库时都会补进库根
* （对齐 WorkBuddy 资料库的内置介绍 HTML）。
* 缺了就补（重启后删除会被还原）；已存在的内容绝不覆盖，用户改过的保留。
*/
const STYLE = `
  <style>
    body { font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; margin: 0; padding: 48px 56px; color: #1f2329; line-height: 1.75; background: #fff; }
    h1 { font-size: 26px; margin: 0 0 8px; }
    h2 { font-size: 17px; margin: 32px 0 8px; padding-left: 10px; border-left: 3px solid #3370ff; }
    p, li { font-size: 14px; color: #4e5566; }
    .sub { color: #8f959e; font-size: 14px; margin: 0 0 24px; }
    .card { background: #f5f6f7; border-radius: 10px; padding: 16px 20px; margin: 12px 0; }
    .card b { color: #1f2329; }
    code { background: #eff0f1; border-radius: 4px; padding: 1px 6px; font-size: 13px; }
  </style>`;
const INTRO_FILES = [{
	name: "欢迎使用资料库.html",
	html: `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>欢迎使用资料库</title>${STYLE}</head>
<body>
  <h1>欢迎使用资料库</h1>
  <p class="sub">dsh-library · 你的 Agent 产物自动归档处</p>

  <h2>这是什么</h2>
  <p>资料库是 Agent 工作产物的家。Agent 在对话中生成的文件会自动收进来，你在这里统一查看、预览、整理，不用再到处找文件。</p>

  <h2>三分钟上手</h2>
  <div class="card"><b>本地产物</b> —— 左侧菜单点「本地产物」，按工作区 → 会话分组看 Agent 刚生成的文件，点任意文件右侧抽屉直接预览内容。</div>
  <div class="card"><b>我的资料</b> —— 库里的全部文件。支持搜索、按类型筛选、收藏、重命名、移动、删除（删除进回收站，可恢复）。</div>
  <div class="card"><b>新建</b> —— 左侧菜单点「新建」，直接创建 Markdown / CSV / HTML / Word / Excel / PPT，也能上传文件、添加链接、新建文件夹。</div>

  <h2>文件从哪来</h2>
  <p>Agent 用写入工具产出的文件，会自动复制一份到本库的 <code>inbox/</code> 目录，原处的文件不受影响。只有插件安装之后产生的会话产物才会收录，历史产物不回填。</p>
</body>
</html>`
}, {
	name: "功能指南.html",
	html: `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>功能指南</title>${STYLE}</head>
<body>
  <h1>功能指南</h1>
  <p class="sub">dsh-library · 进阶能力一览</p>

  <h2>修改要确认，绝不直接覆盖</h2>
  <p>Agent 想改库里<b>已有</b>的文件时，改动不会直接落盘，而是进入左侧菜单的「待确认」队列。你逐条看过之后，接受才写入，拒绝就丢弃。新文件则免确认直接进来。</p>

  <h2>固定引用（pin）</h2>
  <p>你引用了某个文件之后它又被改了？读取时插件会给你 pin 时刻的版本并提示漂移，避免基于过期内容做决策。在面板底部「固定引用」里可以查看和释放。</p>

  <h2>云同步（腾讯云 COS）</h2>
  <p>左侧菜单底部「云同步」里填入 COS 的地址、Bucket、密钥即可启用。语义刻意简单：本地永远是主库，云端是镜像；按修改时间新盖旧；删除不传播（任一端删文件不会影响另一端）。开启自动推送后，每次写入 5 秒后自动同步。</p>

  <h2>回收站</h2>
  <p>删除的文件先进 <code>.dsh-library/.trash/</code>，误删可以手动捞回；清空回收站才彻底删除。</p>

  <h2>这两个介绍页</h2>
  <p>它们是普通 HTML 文件，就在库根目录。看完可以直接删除，插件不会重新生成。</p>
</body>
</html>`
}];
// src/store.ts
/**
* dsh-library 存储层：文件本体直存，元数据收在 .dsh-library/ 隐藏目录。
*
* 布局：
*   $DSH_HOME/library/            库根（可配置覆盖）
*     *.html                      内置的两个介绍页（首次初始化时补，用户可删可改）
*     inbox/                      Agent 自动归位的落点（有产物时才出现，不预建空目录）
*     .dsh-library/               插件元数据（不与用户文件混放）
*       pending/                  待确认队列（持久化，崩溃不丢）
*       pins/                     固定修订引用快照
*
* 初始化"原地收编"：只补建缺失内容，绝不移动/改写已有文件。
*/
/** 库根：DSH_LIBRARY_ROOT（兼容旧名 DSH_WB_DESK_ROOT）覆盖 > DSH_HOME/library > ~/.dsh/library */
const LIBRARY_ROOT = process.env.DSH_LIBRARY_ROOT ?? process.env.DSH_WB_DESK_ROOT ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "library");
/** 插件元数据目录（隐藏，与用户文件分离）。 */
const META_DIR = join(LIBRARY_ROOT, ".dsh-library");
const PENDING_DIR = join(META_DIR, "pending");
const PINS_DIR = join(META_DIR, "pins");
/** 回收站：删除的文件移到这里可恢复，不参与树与搜索。 */
const TRASH_DIR = join(META_DIR, ".trash");
/**
* 初始化库：mkdir recursive 对已存在目录是幂等 no-op；
* 两个介绍页是插件固定内置内容，缺了就补、已有不覆盖。
*/
async function initLibrary() {
	await mkdir(META_DIR, { recursive: true });
	await mkdir(PENDING_DIR, { recursive: true });
	await mkdir(PINS_DIR, { recursive: true });
	for (const file of INTRO_FILES) {
		const abs = join(LIBRARY_ROOT, file.name);
		if (!existsSync(abs)) await writeFile(abs, file.html, "utf8");
	}
}
/** 库内相对路径 → 绝对路径（调用方需已校验无 .. 越界）。 */
function inLibrary(relativePath) {
	return join(LIBRARY_ROOT, relativePath);
}
/** 判断绝对路径是否落在库内。 */
function isInsideLibrary(absolutePath) {
	const rel = relative(resolve(LIBRARY_ROOT), resolve(absolutePath));
	return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
// src/candidate.ts
async function readUtf8File(path) {
	const buffer = await readFile$1(path);
	if (buffer.includes(0)) throw new Error("二进制文件不能进入文本待确认流程");
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
	} catch {
		throw new Error("文件不是有效 UTF-8 文本，不能进入待确认流程");
	}
}
function replacement(base, edit) {
	const oldText = typeof edit.old_string === "string" ? edit.old_string : typeof edit.oldString === "string" ? edit.oldString : typeof edit.old_str === "string" ? edit.old_str : void 0;
	const newText = typeof edit.new_string === "string" ? edit.new_string : typeof edit.newString === "string" ? edit.newString : typeof edit.new_str === "string" ? edit.new_str : void 0;
	if (oldText === void 0 || newText === void 0 || oldText === "") throw new Error("编辑参数缺少有效的原文与替换内容");
	const parts = base.split(oldText);
	const count = parts.length - 1;
	if (count === 0) throw new Error("编辑要替换的原文不存在，未生成待确认修改");
	if (edit.replace_all === true || edit.replaceAll === true) return parts.join(newText);
	if (count !== 1) throw new Error("编辑要替换的原文不唯一，未生成待确认修改");
	return parts[0] + newText + parts[1];
}
function buildCandidate(tool, args, baseContent) {
	let content;
	if (tool === "multi_edit") {
		if (!Array.isArray(args.edits) || args.edits.length === 0) throw new Error("多处编辑参数为空");
		content = args.edits.reduce((current, edit) => {
			if (!edit || typeof edit !== "object") throw new Error("多处编辑参数格式无效");
			return replacement(current, edit);
		}, baseContent);
	} else if (tool === "write" || tool === "create_file") {
		if (typeof args.content !== "string") throw new Error("写入参数缺少完整 content，未生成待确认修改");
		content = args.content;
	} else if (tool === "edit" || tool === "str_replace_based_edit_tool") content = replacement(baseContent, args);
	else throw new Error(`暂不支持可靠重建 ${tool} 的候选全文`);
	if (content === baseContent) throw new Error("候选内容与原文件一致，无需创建待确认修改");
	const preview = content.length > 200 ? content.slice(0, 200) + "…" : content;
	return {
		content,
		summary: preview
	};
}
// src/paths.ts
function inside(root, target, allowRoot) {
	const rel = relative(resolve(root), resolve(target));
	if (!rel) return allowRoot;
	return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
function normalizedSegment(value) {
	return process.platform === "win32" ? value.replace(/[. ]+$/g, "").toLowerCase() : value;
}
function metadataPath(root, target) {
	const first = relative(resolve(root), resolve(target)).split(sep)[0];
	return normalizedSegment(first) === normalizedSegment(".dsh-library");
}
function libraryRelativePath(input, allowRoot = false) {
	if (typeof input !== "string" || input.includes("\0") || /^([A-Za-z]:[\\/]|\\\\|\/)/.test(input)) throw new Error("非法库内路径");
	const rel = input.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/g, "");
	if (!rel && !allowRoot) throw new Error("非法库内路径");
	if (rel.split("/").some((segment) => segment === "." || segment === ".." || process.platform === "win32" && /[. ]$/.test(segment))) throw new Error("非法库内路径");
	const abs = resolve(LIBRARY_ROOT, "." + sep + rel);
	if (!inside(LIBRARY_ROOT, abs, allowRoot) || metadataPath(LIBRARY_ROOT, abs)) throw new Error("不能访问插件元数据");
	return {
		abs,
		rel
	};
}
async function resolveRealPath(path) {
	try {
		return await realpath(path);
	} catch {
		let ancestor = resolve(path);
		const missing = [];
		for (;;) try {
			const real = await realpath(ancestor);
			return join(real, ...missing);
		} catch {
			const parent = dirname(ancestor);
			if (parent === ancestor) throw new Error("目标路径不存在");
			missing.unshift(ancestor.slice(parent.length + 1));
			ancestor = parent;
		}
	}
}
async function libraryRealLocation(path) {
	const rootReal = await realpath(LIBRARY_ROOT);
	const real = await resolveRealPath(path);
	return {
		real,
		inside: inside(rootReal, real, false),
		metadata: metadataPath(rootReal, real)
	};
}
async function realLibraryPath(path, allowRoot = false) {
	const rootReal = await realpath(LIBRARY_ROOT);
	const real = await resolveRealPath(path);
	if (!inside(rootReal, real, allowRoot) || metadataPath(rootReal, real)) throw new Error("真实路径越出资料库范围");
	if (!allowRoot && resolve(real) === resolve(rootReal)) throw new Error("目标必须是库内文件");
	return real;
}
// src/pending.ts
function hashOf$1(content) {
	return createHash("sha256").update(content, "utf8").digest("hex");
}
function pendingFile(change) {
	const timestamp = change.createdAt.replace(/[^0-9A-Za-z_-]/g, "-");
	const id = change.id.replace(/[^0-9A-Za-z-]/g, "").slice(0, 8);
	return join(PENDING_DIR, `${timestamp}-${id}.json`);
}
function normalize(stored) {
	const candidate = stored.candidateContent ?? stored.content ?? "";
	return {
		schemaVersion: 1,
		id: String(stored.id ?? ""),
		sessionId: stored.sessionId && stored.sessionId !== "未知会话" ? stored.sessionId : "",
		createdAt: String(stored.createdAt ?? ""),
		tool: String(stored.tool ?? ""),
		targetPath: String(stored.targetPath ?? ""),
		summary: String(stored.summary ?? ""),
		baseHash: String(stored.baseHash ?? ""),
		baseContent: String(stored.baseContent ?? ""),
		candidateContent: candidate,
		status: stored.status ?? "pending",
		...stored.rejectReason ? { rejectReason: stored.rejectReason } : {},
		...stored.resolvedAt ? { resolvedAt: stored.resolvedAt } : {},
		...stored.feedbackDeliveredAt ? { feedbackDeliveredAt: stored.feedbackDeliveredAt } : {},
		...stored.acceptingAt ? { acceptingAt: stored.acceptingAt } : {}
	};
}
async function saveRecord(file, change) {
	await writeFile(file, JSON.stringify(change, null, 2), "utf8");
}
async function migrateLegacy(change, stored, file) {
	if (stored.schemaVersion === 1 && stored.status === "conflicted" && !stored.baseHash) return change;
	if (stored.schemaVersion === 1 && typeof stored.candidateContent === "string" && stored.baseHash) try {
		await realLibraryPath(change.targetPath);
		return change;
	} catch {}
	const conflicted = {
		...change,
		status: "conflicted"
	};
	await saveRecord(file, conflicted);
	return conflicted;
}
const ACCEPTING_RECOVERY_MS = 3e4;
async function recoverAccepting(change, file) {
	if (change.status !== "accepting") return change;
	const started = Date.parse(change.acceptingAt ?? "");
	if (Number.isFinite(started) && Date.now() - started < ACCEPTING_RECOVERY_MS) return change;
	let matches = false;
	try {
		matches = hashOf$1(await readUtf8File(await realLibraryPath(change.targetPath))) === hashOf$1(change.candidateContent);
	} catch {
		matches = false;
	}
	if (matches) {
		const accepted = {
			...change,
			status: "accepted",
			resolvedAt: change.resolvedAt ?? (/* @__PURE__ */ new Date()).toISOString()
		};
		delete accepted.acceptingAt;
		await saveRecord(file, accepted);
		await rename(file, file + ".resolved");
		return null;
	}
	const conflicted = {
		...change,
		status: "conflicted"
	};
	delete conflicted.acceptingAt;
	await saveRecord(file, conflicted);
	return conflicted;
}
async function replaceCandidate(change, targetReal) {
	let current = await readUtf8File(targetReal);
	if (hashOf$1(current) !== change.baseHash) return false;
	const temp = join(dirname(targetReal), `.${basename(targetReal)}.dsh-library-${randomUUID()}.tmp`);
	try {
		await writeFile(temp, change.candidateContent, {
			encoding: "utf8",
			flag: "wx"
		});
		current = await readUtf8File(targetReal);
		if (hashOf$1(current) !== change.baseHash) return false;
		await rename(temp, targetReal);
		return true;
	} finally {
		await unlink(temp).catch(() => {});
	}
}
async function enqueue(input) {
	await realLibraryPath(input.targetPath);
	await mkdir(PENDING_DIR, { recursive: true });
	const change = {
		schemaVersion: 1,
		id: randomUUID(),
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: "pending",
		...input
	};
	await saveRecord(pendingFile(change), change);
	return change;
}
async function listPending() {
	await mkdir(PENDING_DIR, { recursive: true });
	const files = (await readdir(PENDING_DIR)).filter((file) => file.endsWith(".json")).sort();
	const changes = [];
	for (const name of files) {
		const file = join(PENDING_DIR, name);
		try {
			const stored = JSON.parse(await readFile$1(file, "utf8"));
			const recovered = await recoverAccepting(normalize(stored), file);
			if (!recovered) continue;
			const change = await migrateLegacy(recovered, stored, file);
			if (change.id && (change.status === "pending" || change.status === "accepting" || change.status === "conflicted")) changes.push(change);
		} catch {}
	}
	return changes;
}
async function findPending(id) {
	const found = (await listPending()).find((change) => change.id === id || change.id.startsWith(id));
	return found ? {
		change: found,
		file: pendingFile(found)
	} : null;
}
async function resolvePending(id, action, reason = "") {
	const found = await findPending(id);
	if (!found) return { kind: "not-found" };
	const { change, file } = found;
	const resolvedAt = (/* @__PURE__ */ new Date()).toISOString();
	if (change.status === "accepting") return {
		kind: "busy",
		change
	};
	if (action === "reject") {
		const rejected = {
			...change,
			status: "rejected",
			rejectReason: reason.trim() || "用户拒绝，未填写理由",
			resolvedAt
		};
		await saveRecord(file, rejected);
		await rename(file, file + ".rejected");
		return {
			kind: "ok",
			change: rejected
		};
	}
	if (change.status === "conflicted") return {
		kind: "conflict",
		change
	};
	let targetReal;
	try {
		targetReal = await realLibraryPath(change.targetPath);
	} catch {
		const conflicted = {
			...change,
			status: "conflicted"
		};
		await saveRecord(file, conflicted);
		return {
			kind: "conflict",
			change: conflicted
		};
	}
	if (!change.baseHash) {
		const conflicted = {
			...change,
			status: "conflicted"
		};
		await saveRecord(file, conflicted);
		return {
			kind: "conflict",
			change: conflicted
		};
	}
	const accepting = {
		...change,
		status: "accepting",
		acceptingAt: resolvedAt,
		resolvedAt
	};
	await saveRecord(file, accepting);
	let replaced = false;
	try {
		replaced = await replaceCandidate(accepting, targetReal);
	} catch {
		replaced = false;
	}
	if (!replaced) {
		const conflicted = {
			...accepting,
			status: "conflicted"
		};
		delete conflicted.acceptingAt;
		await saveRecord(file, conflicted);
		return {
			kind: "conflict",
			change: conflicted
		};
	}
	const accepted = {
		...accepting,
		status: "accepted"
	};
	delete accepted.acceptingAt;
	await saveRecord(file, accepted);
	await rename(file, file + ".resolved");
	return {
		kind: "ok",
		change: accepted
	};
}
async function rejectionFeedback(sessionId) {
	if (!sessionId || sessionId === "未知会话") return [];
	await mkdir(PENDING_DIR, { recursive: true });
	const files = (await readdir(PENDING_DIR)).filter((file) => file.endsWith(".json.rejected")).sort();
	const feedback = [];
	for (const name of files) try {
		const change = normalize(JSON.parse(await readFile$1(join(PENDING_DIR, name), "utf8")));
		if (change.sessionId !== sessionId || change.feedbackDeliveredAt || !change.resolvedAt) continue;
		feedback.push({
			id: change.id,
			path: relative(LIBRARY_ROOT, change.targetPath).replaceAll("\\", "/"),
			reason: change.rejectReason || "用户拒绝，未填写理由",
			resolvedAt: change.resolvedAt
		});
	} catch {}
	return feedback;
}
async function markFeedbackDelivered(sessionId, ids) {
	if (!ids.length) return;
	const wanted = new Set(ids);
	const files = (await readdir(PENDING_DIR)).filter((file) => file.endsWith(".json.rejected"));
	for (const name of files) {
		const file = join(PENDING_DIR, name);
		try {
			const change = normalize(JSON.parse(await readFile$1(file, "utf8")));
			if (change.sessionId !== sessionId || !wanted.has(change.id)) continue;
			await saveRecord(file, {
				...change,
				feedbackDeliveredAt: (/* @__PURE__ */ new Date()).toISOString()
			});
		} catch {}
	}
}
// src/sessionmeta.ts
/**
* 会话元数据解析：把台账里的 sessionId 翻译成人类可读的
* 「DSH 工作区名 + 会话标题」（本地产物按 工作区/会话/文件 三级分组）。
*
* 数据源：$DSH_HOME/sessions/<编码工作区>/<sessionId>/session.v4.jsonl.zstd
*   - 第 1 帧第 1 行是 session 元信息（cwd → 工作区名）
*   - 后续帧里的 session/title 事件给出标题，取最后一条（LLM 精修会覆盖兜底标题）
*
* 文件是多帧拼接的 zstd（按 magic 0xFD2FB528 切帧）；运行时不支持 zstd
* 或文件缺失时返回 null，调用方走兜底展示。结果按文件 mtime 缓存。
*/
/** Node ≥22.15 才有 zstd；运行时没有就整体降级为「解析不到」（兜底展示），不能拖垮插件加载。 */
const zstdDecompress$1 = zlib.zstdDecompressSync;
const SESSIONS_ROOT$1 = join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "sessions");
const ZSTD_MAGIC$1 = Buffer.from("28b52ffd", "hex");
const metaCache = /* @__PURE__ */ new Map();
/** sessionId → 会话目录绝对路径（目录清单按 TTL 缓存，避免每次全量扫） */
const dirCache = /* @__PURE__ */ new Map();
let dirListCache = null;
const DIR_LIST_TTL = 6e4;
async function workspaceDirs() {
	if (dirListCache && Date.now() - dirListCache.time < DIR_LIST_TTL) return dirListCache.dirs;
	let dirs = [];
	try {
		dirs = (await readdir(SESSIONS_ROOT$1, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(SESSIONS_ROOT$1, e.name));
	} catch {
		dirs = [];
	}
	dirListCache = {
		time: Date.now(),
		dirs
	};
	return dirs;
}
/** 定位某个 sessionId 的日志文件；找不到返回 null。 */
async function locateSessionFile(sessionId) {
	const hit = dirCache.get(sessionId);
	if (hit) return hit;
	for (const wsDir of await workspaceDirs()) {
		const file = join(wsDir, sessionId, "session.v4.jsonl.zstd");
		try {
			await stat(file);
			dirCache.set(sessionId, file);
			return file;
		} catch {}
	}
	return null;
}
/** 逐帧解压并提取 cwd（工作区名）与最后的会话标题。 */
function parseSessionFile(buf) {
	if (!zstdDecompress$1) return null;
	const offsets = [0];
	for (let i = buf.indexOf(ZSTD_MAGIC$1, 4); i !== -1; i = buf.indexOf(ZSTD_MAGIC$1, i + 4)) offsets.push(i);
	let cwd = "";
	let title = "";
	for (let k = 0; k < offsets.length; k++) {
		const end = k + 1 < offsets.length ? offsets[k + 1] : buf.length;
		let out;
		try {
			out = zstdDecompress$1(buf.subarray(offsets[k], end));
		} catch {
			continue;
		}
		for (const line of out.toString("utf8").split("\n")) {
			if (!line) continue;
			if (!cwd && line.startsWith("{\"type\":\"session\"")) {
				try {
					const meta = JSON.parse(line);
					if (typeof meta.cwd === "string") cwd = meta.cwd;
				} catch {}
				continue;
			}
			if (line.startsWith("{\"type\":\"session/title\"")) try {
				const ev = JSON.parse(line);
				if (typeof ev.data?.title === "string" && ev.data.title) title = ev.data.title;
			} catch {}
		}
	}
	if (!cwd && !title) return null;
	const norm = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
	return {
		wsName: cwd ? norm.toLowerCase() === homedir().replaceAll("\\", "/").toLowerCase() ? "主目录" : basename(norm) : "",
		title
	};
}
/**
* 解析 sessionId → 工作区名 + 会话标题。
* 任何一步失败都返回 null（调用方用 sessionId 截断展示兜底）。
*/
async function resolveSessionMeta(sessionId) {
	if (!sessionId || sessionId === "未知会话") return null;
	const file = await locateSessionFile(sessionId);
	if (!file) return null;
	let mtimeMs;
	try {
		mtimeMs = (await stat(file)).mtimeMs;
	} catch {
		return null;
	}
	const cached = metaCache.get(sessionId);
	if (cached && cached.mtimeMs === mtimeMs) return cached.meta;
	let meta = null;
	try {
		meta = parseSessionFile(await readFile$1(file));
	} catch {
		meta = null;
	}
	metaCache.set(sessionId, {
		mtimeMs,
		meta
	});
	return meta;
}
/** 会话日志的最后活动时间（mtime）；会话结束后不再增长。定位不到返回 null。 */
async function sessionLastActive(sessionId) {
	if (!sessionId || sessionId === "未知会话") return null;
	const file = await locateSessionFile(sessionId);
	if (!file) return null;
	try {
		return (await stat(file)).mtimeMs;
	} catch {
		return null;
	}
}
/**
* 读取某条持久化用户消息的纯文本（聊天消息「存入资料库」用）。
* 消息 id 来自日志事件 data.id；只要 source.kind === 'user' 的真实消息，
* 跳过 system-reminder 之类的上下文注入。
* 找不到 / 运行时无 zstd 时返回 null。
*/
async function readUserMessageText(sessionId, messageId) {
	if (!sessionId || sessionId === "未知会话" || !messageId || !zstdDecompress$1) return null;
	const file = await locateSessionFile(sessionId);
	if (!file) return null;
	let buf;
	try {
		buf = await readFile$1(file);
	} catch {
		return null;
	}
	const needle = `"id":"${messageId}"`;
	const offsets = [0];
	for (let i = buf.indexOf(ZSTD_MAGIC$1, 4); i !== -1; i = buf.indexOf(ZSTD_MAGIC$1, i + 4)) offsets.push(i);
	for (let k = 0; k < offsets.length; k++) {
		const end = k + 1 < offsets.length ? offsets[k + 1] : buf.length;
		let out;
		try {
			out = zstdDecompress$1(buf.subarray(offsets[k], end));
		} catch {
			continue;
		}
		const text = out.toString("utf8");
		if (!text.includes(needle)) continue;
		for (const line of text.split("\n")) {
			if (!line || !line.startsWith("{\"type\":\"user/message\"") || !line.includes(needle)) continue;
			try {
				const ev = JSON.parse(line);
				if (ev.data?.id !== messageId || ev.data?.source?.kind !== "user") continue;
				const joined = (ev.data?.content || []).filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
				if (joined) return joined;
			} catch {}
		}
	}
	return null;
}
// src/pins.ts
/**
* 固定修订引用（需求文档 3.3）：Agent 首次读取库内文件时打快照（pin），
* 之后同会话再次读取时，若文件已漂移，Agent 拿到的仍是 pin 时刻版本并收到漂移提示。
*
* 存储布局（.dsh-library/pins/）：
*   <hash8>-<ts>.json   pin 快照本体（内容 + 元数据）
*   active.json         { [库内相对路径]: { pinId, hash, createdAt } } 当前生效 pin 索引
*
* 生命周期跟随会话：v0.1 由 UI「释放」或用户手动清理 active.json 条目；
* 后续接入宿主会话生命周期事件后自动清理。
*/
const ACTIVE_FILE = join(PINS_DIR, "active.json");
function hashOf(content) {
	return createHash("sha256").update(content, "utf8").digest("hex");
}
async function readActiveIndex() {
	try {
		return JSON.parse(await readFile$1(ACTIVE_FILE, "utf8"));
	} catch {
		return {};
	}
}
async function writeActiveIndex(index) {
	await mkdir(PINS_DIR, { recursive: true });
	await writeFile(ACTIVE_FILE, JSON.stringify(index, null, 2), "utf8");
}
/**
* 读取库内文件时的 pin 语义：
* - 无 pin → 以当前内容新建（首次固定）；
* - 有 pin 且未漂移 → 直接复用；
* - 有 pin 且已漂移 → 保持旧 pin，返回漂移信息（Agent 拿固定版本 + 提示）。
*/
async function pinForRead(absPath, relPath, sessionId = "") {
	if (!existsSync(absPath)) return null;
	const current = await readFile$1(absPath, "utf8");
	const currentHash = hashOf(current);
	const index = await readActiveIndex();
	const active = index[relPath];
	if (!active) {
		const pin = {
			id: randomUUID(),
			relPath,
			content: current,
			hash: currentHash,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			...sessionId && sessionId !== "未知会话" ? { sessionId } : {}
		};
		await mkdir(PINS_DIR, { recursive: true });
		await writeFile(join(PINS_DIR, `${pin.hash.slice(0, 8)}-${Date.now()}.json`), JSON.stringify(pin, null, 2), "utf8");
		index[relPath] = {
			pinId: pin.id,
			hash: pin.hash,
			createdAt: pin.createdAt,
			...pin.sessionId ? { sessionId: pin.sessionId } : {}
		};
		await writeActiveIndex(index);
		return {
			pin,
			created: true,
			drifted: false
		};
	}
	if (active.hash === currentHash) return {
		pin: {
			id: active.pinId,
			relPath,
			content: current,
			hash: active.hash,
			createdAt: active.createdAt,
			...active.sessionId ? { sessionId: active.sessionId } : {}
		},
		created: false,
		drifted: false
	};
	const pinFile = await findPinFile(active.hash);
	return {
		pin: pinFile ? JSON.parse(await readFile$1(pinFile, "utf8")) : {
			id: active.pinId,
			relPath,
			content: "",
			hash: active.hash,
			createdAt: active.createdAt
		},
		created: false,
		drifted: true,
		current: {
			content: current,
			hash: currentHash
		}
	};
}
/** 快照文件按内容 hash 前 8 位命名，按 hash 定位（历史上曾误用 pinId 前缀，兜底也试一次）。 */
async function findPinFile(hash) {
	try {
		const files = await readdir(PINS_DIR);
		const prefix = hash.slice(0, 8).toLowerCase();
		const hit = files.find((f) => f.endsWith(".json") && f !== "active.json" && f.toLowerCase().startsWith(prefix + "-"));
		return hit ? join(PINS_DIR, hit) : null;
	} catch {
		return null;
	}
}
/** 列出全部生效 pin（相对路径 + 元数据，不含内容）。 */
async function listActivePins() {
	const index = await readActiveIndex();
	const out = [];
	for (const [relPath, active] of Object.entries(index)) {
		let drifted = true;
		try {
			drifted = hashOf(await readFile$1(inLibrary(relPath), "utf8")) !== active.hash;
		} catch {
			drifted = true;
		}
		out.push({
			relPath,
			pinId: active.pinId,
			hash: active.hash,
			createdAt: active.createdAt,
			drifted
		});
	}
	return out;
}
/** 释放（重新固定入口）：删除 pin 索引条目与快照文件；下次读取会重新固定。 */
async function releasePin(relPath) {
	const index = await readActiveIndex();
	const active = index[relPath];
	if (!active) return false;
	delete index[relPath];
	await writeActiveIndex(index);
	const file = await findPinFile(active.hash);
	if (file) try {
		await unlink(file);
	} catch {}
	return true;
}
const DAY_MS$1 = 864e5;
/** 没有被索引引用的快照文件超过这个天数就删掉。 */
const ORPHAN_SNAPSHOT_DAYS = 30;
/**
* 自动清理：会话最后活动时间（定位不到会话时退回 pin 创建时间）超过保留期即释放。
* 同时清掉已无索引引用、且超过 30 天的孤儿快照文件。
*/
async function cleanupPins(retentionDays) {
	const index = await readActiveIndex();
	const now = Date.now();
	const keepMs = Math.min(365, Math.max(1, retentionDays)) * DAY_MS$1;
	let removed = 0;
	for (const [relPath, active] of Object.entries(index)) {
		const lastActive = active.sessionId ? await sessionLastActive(active.sessionId) ?? Date.parse(active.createdAt) : Date.parse(active.createdAt);
		if (!Number.isFinite(lastActive) || now - lastActive <= keepMs) continue;
		delete index[relPath];
		const file = await findPinFile(active.hash);
		if (file) try {
			await unlink(file);
		} catch {}
		removed++;
	}
	if (removed > 0) await writeActiveIndex(index);
	try {
		const pinnedPrefixes = new Set(Object.values(index).map((a) => a.hash.slice(0, 8).toLowerCase()));
		for (const f of await readdir(PINS_DIR)) {
			if (f === "active.json" || !f.endsWith(".json")) continue;
			if (pinnedPrefixes.has(f.slice(0, 8).toLowerCase())) continue;
			const p = join(PINS_DIR, f);
			if (now - (await stat(p)).mtimeMs > ORPHAN_SNAPSHOT_DAYS * DAY_MS$1) {
				await unlink(p);
				removed++;
			}
		}
	} catch {}
	return removed;
}
// src/artifacts.ts
/**
* 产物台账（对标 WorkBuddy「本地产物」按会话列产物）：
* Agent 每次产出被归位/确认入库时，记录会话、工具、来源与库内落点，
* JSONL 追加写（.dsh-library/provenance.jsonl），供面板按会话分组展示。
*/
const LEDGER = join(META_DIR, "provenance.jsonl");
/**
* 从 exec.agent 防御式提取会话标识。
* 宿主 Agent 类型未公开稳定字段，按常见命名逐个试探，取不到给"未知会话"。
*/
function sessionIdOf(agent) {
	if (agent && typeof agent === "object") {
		const a = agent;
		for (const key of [
			"sessionId",
			"session_id",
			"sessionKey",
			"id",
			"name"
		]) if (typeof a[key] === "string" && a[key].length > 0) return a[key];
		const session = a.session;
		if (session && typeof session === "object") for (const key of [
			"id",
			"sessionId",
			"session_id"
		]) {
			const v = session[key];
			if (typeof v === "string" && v.length > 0) return v;
		}
	}
	return "未知会话";
}
/** 追加一条台账（失败静默：台账不能影响归位主流程）。 */
async function appendArtifact(record) {
	try {
		await appendFile(LEDGER, JSON.stringify({
			...record,
			time: (/* @__PURE__ */ new Date()).toISOString()
		}) + "\n", "utf8");
	} catch {}
}
/** 读取全部台账，最新在前。 */
async function readArtifacts() {
	try {
		const text = await readFile$1(LEDGER, "utf8");
		return text.trim() ? text.trim().split("\n").map((line) => {
			try {
				return JSON.parse(line);
			} catch {
				return null;
			}
		}).filter((r) => r !== null).reverse() : [];
	} catch {
		return [];
	}
}
// src/cloud.ts
/**
* dsh-library 云同步：单用户、本地优先、云端镜像。
*
* 语义（刻意简单，单用户场景够用）：
*   - 本地库永远是主库，读写都走本地；云端是镜像
*   - syncUp：本地新/改 → 传云端；syncDown：云端新/改 → 拉回本地（按最后修改时间比较）
*   - 删除不传播（任何一端删文件不会同步删另一端，防误删）
*   - 插件元数据目录 .dsh-library/ 不参与同步（pending/pins 是本地语义）
*
* 支持两种「云存储地址」：
*   - S3 兼容：阿里 OSS / 腾讯 COS / AWS S3 / Cloudflare R2 / MinIO（SigV4 签名，纯 crypto 实现）
*   - WebDAV：坚果云 / NAS / Nextcloud（Basic auth + PROPFIND/GET/PUT/MKCOL）
*
* 配置存 META_DIR/cloud.json（本机明文，与 npmrc 同级风险；别提交进 git）。
*/
const CONFIG_FILE$1 = join(META_DIR, "cloud.json");
async function loadCloudConfig() {
	try {
		const cfg = JSON.parse(await readFile$1(CONFIG_FILE$1, "utf8"));
		if (!cfg.endpoint || !cfg.accessKey) return null;
		return cfg;
	} catch {
		return null;
	}
}
async function saveCloudConfig(cfg) {
	await mkdir(META_DIR, { recursive: true });
	await writeFile(CONFIG_FILE$1, JSON.stringify(cfg, null, 2), "utf8");
}
function prefixOf(cfg) {
	const p = (cfg.prefix || "dsh-library").replace(/^\/+|\/+$/g, "");
	return p ? p + "/" : "";
}
/** 列表键统一为去掉前缀的相对键；上传/下载键统一加前缀。 */
function toRelKey(cfg, key) {
	const k = key.replace(/^\/+/, "");
	const p = prefixOf(cfg);
	return k.startsWith(p) ? k.slice(p.length) : k;
}
function sha256hex(buf) {
	return createHash("sha256").update(buf).digest("hex");
}
function hmac(key, data) {
	return createHmac("sha256", key).update(data).digest();
}
function s3Host(cfg) {
	const u = new URL(cfg.endpoint);
	return {
		host: cfg.bucket ? `${cfg.bucket}.${u.host}` : u.host,
		basePath: u.pathname.replace(/\/+$/, "")
	};
}
/**
* 请求目标：默认 virtual-hosted（bucket 进域名），pathStyle 时 bucket 进路径
* （七牛 Kodo / 多数自建 MinIO 只支持这种）。
*/
function s3Target(cfg) {
	const u = new URL(cfg.endpoint);
	const pathStyle = !!cfg.pathStyle && !!cfg.bucket;
	return {
		host: cfg.bucket && !pathStyle ? `${cfg.bucket}.${u.host}` : u.host,
		basePath: u.pathname.replace(/\/+$/, ""),
		bucketPath: pathStyle ? "/" + encodeKey(cfg.bucket) : ""
	};
}
function s3Region(cfg) {
	if (cfg.region && cfg.region.trim()) return cfg.region.trim();
	const m = s3Host(cfg).host.match(/(?:oss|cos)\.([a-z0-9-]+)\./) || s3Host(cfg).host.match(/\.([a-z0-9-]+)\.amazonaws\./);
	return m ? m[1] : "us-east-1";
}
function encodeKey(key) {
	return key.split("/").map(encodeURIComponent).join("/");
}
async function s3Request(cfg, method, key, query, body) {
	const { host, basePath, bucketPath } = s3Target(cfg);
	const region = s3Region(cfg);
	const amzDate = (/* @__PURE__ */ new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
	const dateStamp = amzDate.slice(0, 8);
	const payloadHash = sha256hex(body ?? "");
	const path = basePath + bucketPath + (key ? "/" + encodeKey(key) : bucketPath ? "" : "/");
	const sortedQuery = Object.keys(query).sort().map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(query[k])).join("&");
	const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
	const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
	const canonicalRequest = [
		method,
		path,
		sortedQuery,
		canonicalHeaders,
		signedHeaders,
		payloadHash
	].join("\n");
	const scope = `${dateStamp}/${region}/s3/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		sha256hex(canonicalRequest)
	].join("\n");
	const kSigning = hmac(hmac(hmac(hmac("AWS4" + cfg.secretKey, dateStamp), region), "s3"), "aws4_request");
	const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
	const res = await fetch(`https://${host}${path}${sortedQuery ? "?" + sortedQuery : ""}`, {
		method,
		headers: {
			"x-amz-date": amzDate,
			"x-amz-content-sha256": payloadHash,
			authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
		},
		body
	});
	return {
		status: res.status,
		buffer: Buffer.from(await res.arrayBuffer())
	};
}
async function s3List(cfg) {
	const out = [];
	let token = "";
	for (;;) {
		const query = {
			"list-type": "2",
			"max-keys": "1000",
			prefix: prefixOf(cfg)
		};
		if (token) query["continuation-token"] = token;
		const r = await s3Request(cfg, "GET", "", query);
		const text = r.buffer.toString("utf8");
		if (r.status !== 200) throw new Error(`列出失败（HTTP ${r.status}）：${text.slice(0, 200)}`);
		const blocks = text.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
		for (const b of blocks) {
			const relKey = toRelKey(cfg, decodeURIComponent(b.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] ?? ""));
			const size = Number(b.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
			const lastmod = Date.parse(b.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1] ?? "") || 0;
			if (relKey && !relKey.endsWith("/")) out.push({
				key: relKey,
				size,
				lastmod
			});
		}
		const truncated = /<IsTruncated>true<\/IsTruncated>/.test(text);
		token = text.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? "";
		if (!truncated || !token) break;
	}
	return out;
}
function sha1hex(s) {
	return createHash("sha1").update(s).digest("hex");
}
async function cosRequest(cfg, method, key, query, body) {
	if (!cfg.bucket) throw new Error("COS 需要填 Bucket（存储桶名-APPID）");
	const host = `${cfg.bucket}.${new URL(cfg.endpoint).host}`;
	const signPath = key ? "/" + key : "/";
	const wirePath = key ? "/" + encodeKey(key) : "/";
	const paramPairs = Object.keys(query).sort().map((k) => [k.toLowerCase(), query[k]]);
	const headerPairs = [["host", host]];
	const fmt = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
	const list = (pairs) => pairs.map(([k]) => encodeURIComponent(k)).join(";");
	const nowSec = Math.floor(Date.now() / 1e3);
	const keyTime = `${nowSec - 60};${nowSec + 600}`;
	const stringToSign = `sha1\n${keyTime}\n${sha1hex([
		method.toLowerCase(),
		signPath,
		fmt(paramPairs),
		fmt(headerPairs),
		""
	].join("\n"))}\n`;
	const signKey = createHmac("sha1", cfg.secretKey).update(keyTime).digest("hex");
	const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");
	const auth = `q-sign-algorithm=sha1&q-ak=${encodeURIComponent(cfg.accessKey)}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=${list(headerPairs)}&q-url-param-list=${list(paramPairs)}&q-signature=${signature}`;
	const qs = Object.keys(query).sort().map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(query[k])).join("&");
	const res = await fetch(`https://${host}${wirePath}${qs ? "?" + qs : ""}`, {
		method,
		headers: { authorization: auth },
		body
	});
	return {
		status: res.status,
		buffer: Buffer.from(await res.arrayBuffer())
	};
}
async function cosList(cfg) {
	const out = [];
	let marker = "";
	for (;;) {
		const query = {
			prefix: prefixOf(cfg),
			"max-keys": "1000"
		};
		if (marker) query.marker = marker;
		const r = await cosRequest(cfg, "GET", "", query);
		const text = r.buffer.toString("utf8");
		if (r.status !== 200) throw new Error(`列出失败（HTTP ${r.status}）：${text.slice(0, 200)}`);
		const blocks = text.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
		for (const b of blocks) {
			const relKey = toRelKey(cfg, decodeURIComponent(b.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] ?? ""));
			const size = Number(b.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
			const lastmod = Date.parse(b.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1] ?? "") || 0;
			if (relKey && !relKey.endsWith("/")) out.push({
				key: relKey,
				size,
				lastmod
			});
		}
		if (!/<IsTruncated>true<\/IsTruncated>/.test(text)) break;
		marker = text.match(/<NextMarker>([^<]+)<\/NextMarker>/)?.[1] ?? "";
		if (!marker) break;
	}
	return out;
}
function davAuth(cfg) {
	return "Basic " + Buffer.from(`${cfg.accessKey}:${cfg.secretKey}`).toString("base64");
}
function davUrl(cfg, key) {
	return cfg.endpoint.replace(/\/+$/, "") + "/" + encodeKey(prefixOf(cfg) + key);
}
async function davList(cfg) {
	const res = await fetch(davUrl(cfg, ""), {
		method: "PROPFIND",
		headers: {
			authorization: davAuth(cfg),
			depth: "1",
			"content-type": "application/xml"
		},
		body: "<?xml version=\"1.0\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:getlastmodified/><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>"
	});
	if (res.status === 404) return [];
	if (res.status !== 207) throw new Error(`列出失败（HTTP ${res.status}）：${(await res.text()).slice(0, 200)}`);
	const text = await res.text();
	const out = [];
	const baseHref = new URL(davUrl(cfg, "")).pathname.replace(/\/+$/, "") + "/";
	for (const m of text.matchAll(/<d:response>([\s\S]*?)<\/d:response>/g)) {
		const block = m[1];
		if (/<d:collection/.test(block)) continue;
		const href = decodeURIComponent(block.match(/<d:href>([^<]+)<\/d:href>/)?.[1] ?? "");
		if (!href.startsWith(baseHref)) continue;
		const key = href.slice(baseHref.length);
		if (!key) continue;
		const size = Number(block.match(/<d:getcontentlength>(\d+)<\/d:getcontentlength>/)?.[1] ?? 0);
		const lastmod = Date.parse(block.match(/<d:getlastmodified>([^<]+)<\/d:getlastmodified>/)?.[1] ?? "") || 0;
		out.push({
			key,
			size,
			lastmod
		});
	}
	return out;
}
async function remoteList(cfg) {
	return cfg.protocol === "s3" ? s3List(cfg) : cfg.protocol === "cos" ? cosList(cfg) : davList(cfg);
}
async function remoteGet(cfg, key) {
	const fullKey = prefixOf(cfg) + key;
	if (cfg.protocol === "s3") {
		const r = await s3Request(cfg, "GET", fullKey, {});
		if (r.status !== 200) throw new Error(`下载失败（HTTP ${r.status}）`);
		return r.buffer;
	}
	if (cfg.protocol === "cos") {
		const r = await cosRequest(cfg, "GET", fullKey, {});
		if (r.status !== 200) throw new Error(`下载失败（HTTP ${r.status}）`);
		return r.buffer;
	}
	const res = await fetch(davUrl(cfg, key), { headers: { authorization: davAuth(cfg) } });
	if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
	return Buffer.from(await res.arrayBuffer());
}
async function remotePut(cfg, key, body) {
	const fullKey = prefixOf(cfg) + key;
	if (cfg.protocol === "s3") {
		const r = await s3Request(cfg, "PUT", fullKey, {}, body);
		if (r.status !== 200) throw new Error(`上传失败（HTTP ${r.status}）：${r.buffer.toString("utf8").slice(0, 200)}`);
		return;
	}
	if (cfg.protocol === "cos") {
		const r = await cosRequest(cfg, "PUT", fullKey, {}, body);
		if (r.status !== 200) throw new Error(`上传失败（HTTP ${r.status}）：${r.buffer.toString("utf8").slice(0, 200)}`);
		return;
	}
	const segs = key.split("/").slice(0, -1);
	let cur = "";
	for (const seg of segs) {
		cur = cur ? cur + "/" + seg : seg;
		await fetch(cfg.endpoint.replace(/\/+$/, "") + "/" + encodeKey(prefixOf(cfg) + cur), {
			method: "MKCOL",
			headers: { authorization: davAuth(cfg) }
		}).catch(() => {});
	}
	const res = await fetch(davUrl(cfg, key), {
		method: "PUT",
		headers: { authorization: davAuth(cfg) },
		body
	});
	if (!res.ok && res.status !== 201 && res.status !== 204) throw new Error(`上传失败（HTTP ${res.status}）`);
}
async function localList() {
	const out = [];
	async function walk(dir, rel) {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (rel === "" && entry.name === "inbox") continue;
			const abs = join(dir, entry.name);
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await walk(abs, relPath);
			else if (entry.isFile()) try {
				const st = await stat(abs);
				out.push({
					rel: relPath,
					size: st.size,
					mtime: st.mtimeMs
				});
			} catch {}
		}
	}
	await walk(LIBRARY_ROOT, "");
	return out;
}
/** 把库内单个文件推到云端（relKey 为库内相对路径）。 */
async function pushFile(cfg, relKey) {
	const abs = join(LIBRARY_ROOT, relKey);
	await remotePut(cfg, relKey, await readFile$1(abs));
}
/**
* 生成 COS 预签名 GET 链接（带过期时间）。
* 签名进查询参数：q-url-param-list 为空、q-header-list=host，
* 规范串与线上 query 用同一套编码（对齐 cos-js-sdk-v5 的 getAuth 行为）。
*/
function presignCosGet(cfg, relKey, expiresSec) {
	if (cfg.protocol !== "cos") throw new Error("分享链接目前仅支持腾讯云 COS");
	if (!cfg.bucket) throw new Error("COS 需要填 Bucket（存储桶名-APPID）");
	const host = `${cfg.bucket}.${new URL(cfg.endpoint).host}`;
	const fullKey = prefixOf(cfg) + relKey;
	const signPath = "/" + fullKey;
	const wirePath = "/" + encodeKey(fullKey);
	const nowSec = Math.floor(Date.now() / 1e3);
	const keyTime = `${nowSec - 60};${nowSec + expiresSec}`;
	const query = {
		"q-sign-algorithm": "sha1",
		"q-ak": cfg.accessKey,
		"q-sign-time": keyTime,
		"q-key-time": keyTime,
		"q-header-list": "host",
		"q-url-param-list": ""
	};
	const encodePairs = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
	const stringToSign = `sha1\n${keyTime}\n${sha1hex([
		"get",
		signPath,
		"",
		encodePairs([["host", host]]),
		""
	].join("\n"))}\n`;
	const signKey = createHmac("sha1", cfg.secretKey).update(keyTime).digest("hex");
	const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");
	return `https://${host}${wirePath}?${Object.keys(query).sort().map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`).join("&")}&q-signature=${signature}`;
}
const SKEW_MS = 2e3;
/** 双向镜像：本地新的推上去，云端新的拉下来；删除不传播。 */
async function syncNow(cfg) {
	const [remote, local] = await Promise.all([remoteList(cfg), localList()]);
	const remoteMap = new Map(remote.map((r) => [r.key, r]));
	const localMap = new Map(local.map((l) => [l.rel, l]));
	const result = {
		pushed: 0,
		pulled: 0,
		skipped: 0,
		errors: []
	};
	for (const l of local) {
		const r = remoteMap.get(l.rel);
		if (!(!r || r.lastmod < l.mtime - SKEW_MS || r.size !== l.size && Math.abs(r.lastmod - l.mtime) > SKEW_MS)) {
			result.skipped++;
			continue;
		}
		try {
			await remotePut(cfg, l.rel, await readFile$1(join(LIBRARY_ROOT, l.rel)));
			result.pushed++;
		} catch (e) {
			result.errors.push(`${l.rel}：${e instanceof Error ? e.message : String(e)}`);
		}
	}
	for (const r of remote) {
		if (r.key === "inbox" || r.key.startsWith("inbox/")) {
			result.skipped++;
			continue;
		}
		const l = localMap.get(r.key);
		if (!(!l || l.mtime < r.lastmod - SKEW_MS)) {
			result.skipped++;
			continue;
		}
		try {
			const abs = join(LIBRARY_ROOT, r.key);
			if (r.key.includes("..")) {
				result.errors.push(`${r.key}：非法路径，跳过`);
				continue;
			}
			await mkdir(dirname(abs), { recursive: true });
			await writeFile(abs, await remoteGet(cfg, r.key));
			await utimes(abs, /* @__PURE__ */ new Date(), new Date(r.lastmod));
			result.pulled++;
		} catch (e) {
			result.errors.push(`${r.key}：${e instanceof Error ? e.message : String(e)}`);
		}
	}
	return result;
}
/** 连通性测试：列出前缀内容即可。 */
async function testCloud(cfg) {
	try {
		return {
			ok: true,
			detail: `连接成功，云端前缀下已有 ${(await remoteList(cfg)).length} 个文件`
		};
	} catch (e) {
		return {
			ok: false,
			detail: e instanceof Error ? e.message : String(e)
		};
	}
}
let lastStatus = {
	state: "idle",
	at: 0,
	pushed: 0,
	pulled: 0,
	errors: 0
};
function cloudSyncStatus() {
	return { ...lastStatus };
}
function markSyncStarted() {
	lastStatus = {
		...lastStatus,
		state: "syncing",
		at: Date.now(),
		detail: void 0
	};
}
function markSyncResult(r) {
	lastStatus = {
		state: r.errors.length ? "error" : "ok",
		at: Date.now(),
		pushed: r.pushed,
		pulled: r.pulled,
		errors: r.errors.length,
		detail: r.errors[0]
	};
}
function markSyncFailed(message) {
	lastStatus = {
		...lastStatus,
		state: "error",
		at: Date.now(),
		detail: message
	};
}
let pushTimer = null;
let pushing = false;
function scheduleAutoPush(onDone) {
	if (pushTimer) clearTimeout(pushTimer);
	pushTimer = setTimeout(async () => {
		if (pushing) return;
		pushing = true;
		try {
			const cfg = await loadCloudConfig();
			if (cfg && cfg.autoPush) {
				markSyncStarted();
				try {
					const r = await syncNow(cfg);
					markSyncResult(r);
					onDone?.(r);
				} catch (e) {
					markSyncFailed(e instanceof Error ? e.message : String(e));
				}
			}
		} catch {} finally {
			pushing = false;
		}
	}, 5e3);
}
const MAX_RULES = 50;
const CONFIG_FILE = join(META_DIR, "config.json");
function cleanText(input, max = 120) {
	if (typeof input !== "string") return "";
	return input.trim().replace(/[\u0000-\u001f]/g, "").slice(0, max);
}
function cleanDir(input) {
	if (typeof input !== "string") return "";
	const norm = input.replaceAll("\\", "/").trim().replace(/^\/+|\/+$/g, "");
	if (!norm) return "";
	const segs = norm.split("/");
	if (segs.some((seg) => seg === "" || seg === "." || seg === "..")) return "";
	if ((process.platform === "win32" ? segs[0].replace(/[. ]+$/g, "").toLowerCase() : segs[0]) === ".dsh-library") return "";
	return segs.join("/");
}
function cleanDays(input) {
	const value = typeof input === "number" ? input : Number(input);
	if (!Number.isFinite(value)) return 7;
	return Math.min(365, Math.max(1, Math.round(value)));
}
function sanitizeRules(input) {
	const list = Array.isArray(input) ? input : [];
	const rules = [];
	for (const item of list.slice(0, MAX_RULES)) {
		const raw = item ?? {};
		const ws = cleanText(raw.ws);
		const session = cleanText(raw.session);
		const namePattern = cleanText(raw.namePattern);
		const mimeType = cleanText(raw.mimeType);
		const contentContains = cleanText(raw.contentContains);
		const dir = cleanDir(raw.dir);
		if (!dir || !ws && !session && !namePattern && !mimeType && !contentContains) continue;
		rules.push({
			...ws ? { ws } : {},
			...session ? { session } : {},
			...namePattern ? { namePattern } : {},
			...mimeType ? { mimeType } : {},
			...contentContains ? { contentContains } : {},
			dir
		});
	}
	return rules;
}
function sanitizeConfig(input) {
	const raw = input ?? {};
	return {
		placement: {
			version: 2,
			rules: sanitizeRules(Array.isArray(raw.rules) ? raw.rules : raw.placement?.rules)
		},
		pinRetentionDays: cleanDays(raw.pinRetentionDays)
	};
}
async function loadConfig() {
	try {
		const stored = JSON.parse(await readFile$1(CONFIG_FILE, "utf8"));
		const config = sanitizeConfig(stored);
		if (stored.placement?.version !== 2) {
			const legacy = config.placement.rules;
			config.placement.rules = [...legacy.filter((rule) => rule.session).map((rule) => ({
				session: rule.session,
				dir: rule.dir
			})), ...legacy.filter((rule) => rule.ws).map((rule) => ({
				ws: rule.ws,
				dir: rule.dir
			}))];
		}
		return config;
	} catch {
		return sanitizeConfig({});
	}
}
async function saveConfig(input) {
	const config = sanitizeConfig(input);
	await mkdir(META_DIR, { recursive: true });
	await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf8");
	return config;
}
function globMatch(pattern, name) {
	const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
	return new RegExp("^" + source + "$", "i").test(name);
}
function mimeMatch(pattern, actual) {
	if (pattern.endsWith("/*")) return actual.startsWith(pattern.slice(0, -1));
	return pattern.toLowerCase() === actual.toLowerCase();
}
function ruleMatches(rule, context) {
	const sessionId = context.sessionId && context.sessionId !== "未知会话" ? context.sessionId : "";
	if (rule.session && (!sessionId || !sessionId.startsWith(rule.session))) return false;
	if (rule.ws && rule.ws.toLowerCase() !== (context.wsName || "").toLowerCase()) return false;
	if (rule.namePattern && (!context.name || !globMatch(rule.namePattern, context.name))) return false;
	if (rule.mimeType && (!context.mimeType || !mimeMatch(rule.mimeType, context.mimeType))) return false;
	if (rule.contentContains && !context.contentSample?.includes(rule.contentContains)) return false;
	return true;
}
async function resolveRulePlacement(context) {
	return (await loadConfig()).placement.rules.find((rule) => ruleMatches(rule, context))?.dir ?? null;
}
// src/classify.ts
const CLASSIFIER_TIMEOUT_MS = 2e3;
const entries = [];
let sequence = 0;
function register(owner, classifier) {
	if (!classifier || typeof classifier.name !== "string" || !classifier.name.trim()) throw new Error("分类器名称不能为空");
	if (!Number.isFinite(classifier.priority) || typeof classifier.classify !== "function") throw new Error("分类器定义无效");
	const entry = {
		classifier,
		sequence: ++sequence
	};
	entries.push(entry);
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		const index = entries.indexOf(entry);
		if (index >= 0) entries.splice(index, 1);
	};
	owner.effect(() => dispose);
	return dispose;
}
async function invoke(classifier, file) {
	let timer;
	try {
		return await Promise.race([classifier.classify(file), new Promise((resolve) => {
			timer = setTimeout(() => resolve(null), CLASSIFIER_TIMEOUT_MS);
		})]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
function createLibraryClassifyService() {
	return { register };
}
async function resolvePlacement(file) {
	const ordered = [{
		sequence: 0,
		classifier: {
			name: "dsh-library.rules",
			priority: 100,
			classify: async (context) => resolveRulePlacement({
				sessionId: context.sessionId,
				wsName: context.workspace,
				name: context.name,
				mimeType: context.mimeType,
				contentSample: context.contentSample
			})
		}
	}, ...entries].sort((a, b) => a.classifier.priority - b.classifier.priority || a.sequence - b.sequence);
	for (const entry of ordered) try {
		const target = await invoke(entry.classifier, file);
		if (target === null) continue;
		const dir = cleanDir(target);
		if (dir) return dir;
	} catch {}
	return "inbox";
}
// src/notices.ts
const MAX_NOTICES = 50;
/** 宿主启动标识：客户端发现变了就重置游标，避免重启后 id 回绕导致漏弹/重弹。 */
const NOTICE_BOOT = Math.random().toString(36).slice(2, 10);
let seq = 0;
const ring = [];
function pushFileNotice(input) {
	seq += 1;
	ring.push({
		id: seq,
		at: (/* @__PURE__ */ new Date()).toISOString(),
		...input
	});
	if (ring.length > MAX_NOTICES) ring.splice(0, ring.length - MAX_NOTICES);
}
function listFileNotices(sinceId) {
	return {
		boot: NOTICE_BOOT,
		lastId: seq,
		items: ring.filter((n) => n.id > sinceId)
	};
}
// src/interceptor.ts
/**
* 分级写入拦截器（需求文档 3.1 / 第 6 节）。
*
* 挂载 `tools/pre-execute`（waterfall）与 `tools/post-execute`：
* - 库内已有文件的修改 → deny + 记入持久化待确认队列；
* - 库内新文件 → allow（直落盘，这就是"啊哈时刻"）；
* - �外写入 → allow 原流程，post 阶段按规则归位一份副本到 inbox/。
*
* 拦截的是工具调用而非裸 fs 写入；Agent 用 Bash 落盘拦不到，
* 缓解策略见需求文档第 9 节。
*/
/** 常见写入类工具名（宿主 write/edit/create_file 系；可按宿主实际注册名扩展）。 */
const WRITE_TOOLS$1 = /* @__PURE__ */ new Set([
	"write",
	"edit",
	"create_file",
	"multi_edit",
	"str_replace_based_edit_tool"
]);
/** 常见读取类工具名：pin 固定修订引用的触发点（需求文档 3.3）。 */
const READ_TOOLS = /* @__PURE__ */ new Set([
	"read",
	"read_file",
	"view",
	"cat",
	"open"
]);
const TEXT_MIME = /* @__PURE__ */ new Set([
	".md",
	".txt",
	".csv",
	".html",
	".htm",
	".js",
	".mjs",
	".cjs",
	".ts",
	".tsx",
	".jsx",
	".css",
	".yml",
	".yaml",
	".xml",
	".py",
	".rs",
	".go",
	".java",
	".sh",
	".ps1",
	".log",
	".sql",
	".vue"
]);
async function placementHints(path) {
	const extension = extname(path).toLowerCase();
	const mimeType = extension === ".json" ? "application/json" : TEXT_MIME.has(extension) ? "text/plain" : void 0;
	if (!mimeType) return {};
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(65536);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		const sample = buffer.subarray(0, bytesRead);
		if (sample.includes(0)) return { mimeType };
		try {
			return {
				mimeType,
				contentSample: new TextDecoder("utf-8", { fatal: true }).decode(sample)
			};
		} catch {
			return { mimeType };
		}
	} catch {
		return { mimeType };
	} finally {
		await handle.close();
	}
}
/** 从宽松的工具参数里提取目标文件路径。 */
function extractPath$1(args) {
	for (const key of [
		"path",
		"file_path",
		"filePath",
		"target",
		"targetPath",
		"filename"
	]) if (typeof args[key] === "string" && args[key].length > 0) return args[key];
}
/** pre-execute 的裁决：读取类做 pin，修改类写入拦截，其余放行。 */
async function preExecute(exec) {
	const args = exec.arguments ?? {};
	const target = extractPath$1(args);
	if (!target) return { kind: "allow" };
	if (READ_TOOLS.has(exec.name)) {
		let location;
		try {
			location = await libraryRealLocation(target);
		} catch {
			return isInsideLibrary(target) ? {
				kind: "deny",
				reason: "读取目标无法安全解析，已阻止访问。"
			} : { kind: "allow" };
		}
		if (!location.inside || location.metadata) return isInsideLibrary(target) || location.inside || location.metadata ? {
			kind: "deny",
			reason: "读取目标的真实路径越出资料库范围，已阻止访问。"
		} : { kind: "allow" };
		const rel = relative(LIBRARY_ROOT, location.real).replaceAll("\\", "/");
		const outcome = await pinForRead(location.real, rel, sessionIdOf(exec.agent));
		if (!outcome) return { kind: "allow" };
		if (!outcome.drifted) return { kind: "allow" };
		return {
			kind: "deny",
			reason: `「${rel}」在你引用之后已被修改。本次读取按固定修订引用返回 pin 时刻的版本：\n\n${outcome.pin.content.length > 49152 ? outcome.pin.content.slice(0, 49152) + "\n…（固定版本内容过长已截断，完整内容在 .dsh-library/pins/）" : outcome.pin.content}\n\n如需基于最新内容工作，请提示用户在资料库面板「固定引用」中释放该文件的 pin 后重新读取。`
		};
	}
	if (!WRITE_TOOLS$1.has(exec.name)) return { kind: "allow" };
	let location;
	try {
		location = await libraryRealLocation(target);
	} catch {
		return isInsideLibrary(target) ? {
			kind: "deny",
			reason: "写入目标无法安全解析，已阻止写入。"
		} : { kind: "allow" };
	}
	if (!location.inside || location.metadata) return isInsideLibrary(target) || location.inside || location.metadata ? {
		kind: "deny",
		reason: "写入目标的真实路径越出资料库范围或命中插件元数据，已阻止写入。"
	} : { kind: "allow" };
	const realTarget = location.real;
	if (existsSync(realTarget)) {
		let change;
		try {
			const baseContent = await readUtf8File(realTarget);
			const { content, summary } = buildCandidate(exec.name, args, baseContent);
			const sessionId = sessionIdOf(exec.agent);
			change = await enqueue({
				sessionId: sessionId === "未知会话" ? "" : sessionId,
				tool: exec.name,
				targetPath: realTarget,
				summary: summary || `(工具 ${exec.name} 的待确认修改)`,
				baseHash: createHash("sha256").update(baseContent, "utf8").digest("hex"),
				baseContent,
				candidateContent: content
			});
		} catch (error) {
			return {
				kind: "deny",
				reason: "本次修改未进入待确认队列，原文件未改动：" + (error instanceof Error ? error.message : String(error))
			};
		}
		await appendArtifact({
			sessionId: sessionIdOf(exec.agent),
			tool: exec.name,
			libPath: realTarget,
			kind: "pending"
		});
		return {
			kind: "deny",
			reason: `对资料库内已有文件的修改已进入待确认队列（id: ${change.id.slice(0, 8)}），不会直接覆盖原文件。用户接受后内容将写入；如需立即写入请提示用户在资料库面板确认。`
		};
	}
	return { kind: "allow" };
}
/** post-execute 的裁决：库外成功写入的文件，复制一份按归位规则落库。 */
async function postExecute(exec, failed) {
	if (failed || !WRITE_TOOLS$1.has(exec.name)) return;
	const target = extractPath$1(exec.arguments ?? {});
	if (!target || !existsSync(target)) return;
	const sessionId = sessionIdOf(exec.agent);
	const location = await libraryRealLocation(target).catch(() => null);
	if (location?.inside && !location.metadata) {
		const meta = await resolveSessionMeta(sessionId).catch(() => null);
		pushFileNotice({
			kind: "saved",
			name: basename(location.real),
			libPath: relative(LIBRARY_ROOT, location.real).replaceAll("\\", "/"),
			sessionId,
			sessionTitle: meta?.title
		});
		return;
	}
	try {
		if (!(await stat(target)).isFile()) return;
		const meta = await resolveSessionMeta(sessionId).catch(() => null);
		const hints = await placementHints(target).catch(() => ({}));
		const dest = await relocatedPath(await resolvePlacement({
			sourcePath: target,
			name: basename(target),
			sessionId,
			workspace: meta?.wsName,
			...hints
		}).catch(() => "inbox"), basename(target));
		const destReal = await realLibraryPath(dest);
		await mkdir(dirname(destReal), { recursive: true });
		await copyFile(target, destReal);
		await appendArtifact({
			sessionId,
			tool: exec.name,
			libPath: relative(LIBRARY_ROOT, destReal).replaceAll("\\", "/"),
			sourcePath: target,
			kind: "relocated"
		});
		scheduleAutoPush();
		pushFileNotice({
			kind: "relocated",
			name: basename(dest),
			libPath: relative(LIBRARY_ROOT, destReal).replaceAll("\\", "/"),
			sourcePath: target,
			sessionId,
			sessionTitle: meta?.title
		});
	} catch {}
}
/** 归位目标内的重名文件用时间戳后缀分开保存（wuzeno 的同名分存思路）。 */
async function relocatedPath(dir, filename) {
	const targetDir = dir || "inbox";
	const primary = libraryRelativePath(join(targetDir, filename)).abs;
	try {
		await stat(primary);
	} catch {
		return primary;
	}
	const dot = filename.lastIndexOf(".");
	const stem = dot > 0 ? filename.slice(0, dot) : filename;
	const ext = dot > 0 ? filename.slice(dot) : "";
	return libraryRelativePath(join(targetDir, `${stem}-${Date.now()}${ext}`)).abs;
}
/** 供 post-execute 判断失败与否（结果形状宽松匹配，失败才有 isError/error）。 */
function isFailure(result) {
	if (result == null || typeof result !== "object") return false;
	return "isError" in result && result.isError === true || "error" in result;
}
// src/artifactindex.ts
/**
* 会话产物索引：遍历 $DSH_HOME/sessions 下全部会话日志，
* 解析每个会话里 write/edit 类工具调用的目标文件路径，产出
* 「工作区 / 会话标题 / 产物文件」三级视图数据（本地产物的历史回填）。
*
* 性能：178+ 个会话、百 M 级 zstd，不能请求时同步扫——
* 后台增量扫描（按日志文件 mtime 复用缓存），结果持久化到
* .dsh-library/artifact-index.json；接口先返回已有缓存 + scanning 标记，
* 前端轮询补齐。
*/
const zstdDecompress = zlib.zstdDecompressSync;
const SESSIONS_ROOT = join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "sessions");
const INDEX_FILE = join(META_DIR, "artifact-index.json");
const ZSTD_MAGIC = Buffer.from("28b52ffd", "hex");
const STALE_MS = 6e4;
/** 缓存结构版本：解析规则变化时 +1，旧缓存作废重扫。 */
const INDEX_VERSION = 2;
const WRITE_TOOLS = /* @__PURE__ */ new Set([
	"write",
	"edit",
	"create_file",
	"multi_edit",
	"str_replace_based_edit_tool",
	"ops_write_file",
	"ops_edit_file"
]);
let data = {
	scannedAt: 0,
	sessions: {}
};
let loaded = false;
let scanning = false;
async function loadIndex() {
	if (loaded) return;
	loaded = true;
	try {
		const parsed = JSON.parse(await readFile$1(INDEX_FILE, "utf8"));
		if (parsed && typeof parsed === "object" && parsed.sessions && parsed.version === INDEX_VERSION) data = parsed;
	} catch {}
}
async function saveIndex() {
	try {
		await mkdir(META_DIR, { recursive: true });
		data.version = INDEX_VERSION;
		await writeFile(INDEX_FILE, JSON.stringify(data), "utf8");
	} catch {}
}
/** 与 interceptor 同款：从宽松的工具参数里提取目标文件路径。 */
function extractPath(args) {
	for (const key of [
		"path",
		"file_path",
		"filePath",
		"target",
		"targetPath",
		"filename",
		"outputPath",
		"output_path",
		"output"
	]) if (typeof args[key] === "string" && args[key].length > 0) return args[key];
}
/**
* 一次工具调用产出的文件路径。
* - present：Agent 主动「展示产物」，files[].path 就是交付给用户的文件（含脚本生成的表格）
* - write/edit 系：参数里的目标路径
*/
function producedPaths(name, args) {
	if (name === "present") return (Array.isArray(args.files) ? args.files : []).map((f) => f && typeof f === "object" && typeof f.path === "string" ? f.path : "").filter((p) => p.length > 0);
	const path = extractPath(args);
	return path ? [path] : [];
}
/** 解析单个会话日志：cwd（工作区）、最后的标题、全部写入调用。 */
function parseSession(sessionId, mtimeMs, buf) {
	if (!zstdDecompress) return null;
	const offsets = [0];
	for (let i = buf.indexOf(ZSTD_MAGIC, 4); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) offsets.push(i);
	let cwd = "";
	let title = "";
	const writes = /* @__PURE__ */ new Map();
	for (let k = 0; k < offsets.length; k++) {
		const end = k + 1 < offsets.length ? offsets[k + 1] : buf.length;
		let out;
		try {
			out = zstdDecompress(buf.subarray(offsets[k], end));
		} catch {
			continue;
		}
		for (const line of out.toString("utf8").split("\n")) {
			if (!line) continue;
			if (!cwd && line.startsWith("{\"type\":\"session\"")) {
				try {
					const meta = JSON.parse(line);
					if (typeof meta.cwd === "string") cwd = meta.cwd;
				} catch {}
				continue;
			}
			if (line.startsWith("{\"type\":\"session/title\"")) {
				try {
					const ev = JSON.parse(line);
					if (typeof ev.data?.title === "string" && ev.data.title) title = ev.data.title;
				} catch {}
				continue;
			}
			if (!line.startsWith("{\"type\":\"tool/call\"")) continue;
			try {
				const ev = JSON.parse(line);
				const name = ev.data?.name;
				if (!name || !WRITE_TOOLS.has(name) && name !== "present" || typeof ev.data?.arguments !== "string") continue;
				const args = JSON.parse(ev.data.arguments);
				const time = typeof ev.time === "number" ? ev.time : 0;
				for (const raw of producedPaths(name, args)) {
					const abs = (isAbsolute(raw) ? raw : resolve(cwd || ".", raw)).replaceAll("\\", "/");
					if (!/^[A-Za-z]:\//.test(abs) && !abs.startsWith("/")) continue;
					const prev = writes.get(abs);
					if (!prev || time >= prev.time) writes.set(abs, {
						path: abs,
						tool: name,
						time
					});
				}
			} catch {}
		}
	}
	if (!cwd && writes.size === 0) return null;
	return {
		sessionId,
		mtimeMs,
		cwd,
		title,
		writes: [...writes.values()]
	};
}
/** 收集全部会话日志文件路径。 */
async function listSessionFiles() {
	const out = [];
	let wsDirs;
	try {
		wsDirs = await readdir(SESSIONS_ROOT, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const wsDir of wsDirs) {
		if (!wsDir.isDirectory()) continue;
		let sessions;
		try {
			sessions = await readdir(join(SESSIONS_ROOT, wsDir.name), { withFileTypes: true });
		} catch {
			continue;
		}
		for (const s of sessions) {
			if (!s.isDirectory()) continue;
			const file = join(SESSIONS_ROOT, wsDir.name, s.name, "session.v4.jsonl.zstd");
			out.push({
				file,
				sessionId: s.name
			});
		}
	}
	return out;
}
/** 后台增量扫描：mtime 不变的会话直接复用缓存。 */
async function scan() {
	if (scanning) return;
	scanning = true;
	try {
		await loadIndex();
		const files = await listSessionFiles();
		const alive = new Set(files.map((f) => f.file));
		for (const key of Object.keys(data.sessions)) if (!alive.has(key)) delete data.sessions[key];
		const todo = [];
		for (const f of files) {
			let mtimeMs;
			try {
				mtimeMs = (await stat(f.file)).mtimeMs;
			} catch {
				continue;
			}
			const cached = data.sessions[f.file];
			if (cached && cached.mtimeMs === mtimeMs) continue;
			todo.push({
				...f,
				mtimeMs
			});
		}
		const CONCURRENCY = 4;
		for (let i = 0; i < todo.length; i += CONCURRENCY) await Promise.all(todo.slice(i, i + CONCURRENCY).map(async (t) => {
			try {
				const parsed = parseSession(t.sessionId, t.mtimeMs, await readFile$1(t.file));
				if (parsed) data.sessions[t.file] = parsed;
			} catch {}
		}));
		data.scannedAt = Date.now();
		await saveIndex();
	} finally {
		scanning = false;
	}
}
/**
* cwd → 展示用工作区名。主目录（没选工作区直接启动的会话）不叫
* 用户名目录，显示为「主目录」，与 DSH 侧的认知对齐。
*/
function wsNameOf(cwd) {
	if (!cwd) return "";
	const norm = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
	if (norm.toLowerCase() === homedir().replaceAll("\\", "/").toLowerCase()) return "主目录";
	return basename(norm);
}
/**
* 取当前派生产物（缓存视图）；缓存过期时踢后台扫描，不阻塞返回。
* entries 不做存在性过滤——调用方按需 stat。
*/
async function getDerivedArtifacts() {
	await loadIndex();
	if (!scanning && Date.now() - data.scannedAt > STALE_MS) scan();
	const entries = [];
	for (const s of Object.values(data.sessions)) {
		const ws = wsNameOf(s.cwd);
		for (const w of s.writes) entries.push({
			sessionId: s.sessionId,
			ws,
			title: s.title,
			tool: w.tool,
			sourcePath: w.path,
			time: w.time ? new Date(w.time).toISOString() : ""
		});
	}
	return {
		entries,
		scanning
	};
}
const DAY_MS = 864e5;
/** 回收站文件名形如 <url编码路径>.<删除时间戳>.trash；解析不出时间戳时退回 mtime。 */
async function cleanupTrash(now = Date.now()) {
	if (!existsSync(TRASH_DIR)) return 0;
	let removed = 0;
	let files = [];
	try {
		files = (await readdir(TRASH_DIR)).filter((f) => f.endsWith(".trash"));
	} catch {
		return 0;
	}
	for (const f of files) {
		const p = join(TRASH_DIR, f);
		const base = f.slice(0, -6);
		const ts = Number(base.slice(base.lastIndexOf(".") + 1));
		let deletedAt = Number.isFinite(ts) && ts > 0 ? ts : 0;
		if (!deletedAt) try {
			deletedAt = (await stat(p)).mtimeMs;
		} catch {
			continue;
		}
		if (now - deletedAt <= 30 * DAY_MS) continue;
		try {
			await rm(p, {
				recursive: true,
				force: true
			});
			removed++;
		} catch {}
	}
	return removed;
}
async function runMaintenance() {
	const cfg = await loadConfig().catch(() => null);
	let pins = 0;
	let trash = 0;
	try {
		pins = await cleanupPins(cfg?.pinRetentionDays ?? 7);
	} catch {}
	try {
		trash = await cleanupTrash();
	} catch {}
	return {
		pins,
		trash
	};
}
// src/sheet.ts
/**
* 最小 xlsx 读取器：只依赖 node:zlib 解 zip，不引第三方包。
* 输出供资料库抽屉按宿主预览的样子渲染：值 + 对齐 + 列宽/行高 + 合并单元格。
*/
const MAX_ROWS = 500;
const MAX_COLS = 80;
const MAX_CELLS = 4e4;
/** 读取 zip 中央目录，返回 文件名 → 解压后字节。 */
function readZip(buf) {
	let eocd = -1;
	const stop = Math.max(0, buf.length - 66e3);
	for (let i = buf.length - 22; i >= stop; i--) if (buf.readUInt32LE(i) === 101010256) {
		eocd = i;
		break;
	}
	if (eocd < 0) throw new Error("不是有效的 xlsx：缺少 zip 目录");
	const count = buf.readUInt16LE(eocd + 10);
	let off = buf.readUInt32LE(eocd + 16);
	const out = /* @__PURE__ */ new Map();
	for (let n = 0; n < count; n++) {
		if (off + 46 > buf.length || buf.readUInt32LE(off) !== 33639248) break;
		const method = buf.readUInt16LE(off + 10);
		const csize = buf.readUInt32LE(off + 20);
		const nameLen = buf.readUInt16LE(off + 28);
		const extraLen = buf.readUInt16LE(off + 30);
		const commentLen = buf.readUInt16LE(off + 32);
		const localOff = buf.readUInt32LE(off + 42);
		const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
		const lNameLen = buf.readUInt16LE(localOff + 26);
		const lExtraLen = buf.readUInt16LE(localOff + 28);
		const start = localOff + 30 + lNameLen + lExtraLen;
		const raw = buf.subarray(start, start + csize);
		if (method === 0) out.set(name, raw);
		else if (method === 8) out.set(name, inflateRawSync(raw));
		off += 46 + nameLen + extraLen + commentLen;
	}
	return out;
}
function safeCodePoint(code) {
	try {
		return String.fromCodePoint(code);
	} catch {
		return "";
	}
}
function decodeXml(value) {
	return value.replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => safeCodePoint(Number(dec))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function attr(tag, name) {
	const m = new RegExp("\\b" + name + "=\"([^\"]*)\"").exec(tag);
	return m ? decodeXml(m[1]) : void 0;
}
/** 把一段 XML 里所有同名标签的纯文本拼起来（富文本 run 会被合并）。 */
function textOf(xml, tag) {
	let out = "";
	const re = new RegExp("<" + tag + "\\b[^>]*>([\\s\\S]*?)</" + tag + ">", "g");
	let m;
	while (m = re.exec(xml)) out += decodeXml(m[1].replace(/<[^>]+>/g, ""));
	return out;
}
/** 样式表：单元格样式下标 → 日期标记与显式水平对齐。 */
function cellStyles(zip) {
	const raw = zip.get("xl/styles.xml");
	if (!raw) return [];
	const xml = raw.toString("utf8");
	const custom = /* @__PURE__ */ new Map();
	const fmtRe = /<numFmt\b[^>]*>/g;
	let m;
	while (m = fmtRe.exec(xml)) {
		const id = Number(attr(m[0], "numFmtId"));
		const code = attr(m[0], "formatCode");
		if (Number.isFinite(id) && code) custom.set(id, code);
	}
	const builtinDate = /* @__PURE__ */ new Set([
		14,
		15,
		16,
		17,
		18,
		19,
		20,
		21,
		22,
		45,
		46,
		47
	]);
	const isDateCode = (code) => {
		const bare = code.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "");
		return /[ymdhs]/i.test(bare);
	};
	const out = [];
	const section = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
	if (!section) return out;
	const xfRe = /<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g;
	while (m = xfRe.exec(section[1])) {
		const id = Number(attr("<xf " + m[1] + ">", "numFmtId") || "0");
		const code = custom.get(id);
		let align;
		const inner = m[2] || "";
		const am = /<alignment\b[^>]*>/.exec(inner);
		if (am) {
			const h = attr(am[0], "horizontal");
			if (h === "center" || h === "centerContinuous" || h === "distributed") align = "c";
			else if (h === "right") align = "r";
			else if (h === "left" || h === "justify") align = "l";
		}
		out.push({
			date: builtinDate.has(id) || code !== void 0 && isDateCode(code),
			align
		});
	}
	return out;
}
/** Excel 序列日期（1899-12-30 起）→ 可读文本；带小数时补时分。 */
function serialToText(serial) {
	const ms = Math.round((serial - 25569) * 864e5);
	const d = new Date(ms);
	if (Number.isNaN(d.getTime())) return String(serial);
	const pad = (n) => String(n).padStart(2, "0");
	const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
	if (serial - Math.floor(serial) <= 0) return day;
	return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
function colIndex(ref, fallback) {
	if (!ref) return fallback;
	const letters = /^[A-Za-z]+/.exec(ref);
	if (!letters) return fallback;
	let n = 0;
	for (const ch of letters[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
	return n - 1;
}
function refOf(text) {
	const m = /^([A-Za-z]+)(\d+)$/.exec(text.trim());
	if (!m) return void 0;
	return {
		r: Number(m[2]) - 1,
		c: colIndex(m[1], 0)
	};
}
/** 列宽（Excel 字符宽）→ 像素，公式与宿主预览保持一致。 */
function columnPixels(width) {
	return Math.floor(width < 1 ? width * 12 : width * 7 + 5);
}
function parseSheet(xml, shared, styles) {
	const grid = /* @__PURE__ */ new Map();
	let maxRow = 0;
	let maxCol = 0;
	let truncated = false;
	const merges = [];
	const cols = [];
	const heights = [];
	const mergeRe = /<mergeCell\b[^>]*ref="([^"]+)"[^>]*\/?>/g;
	let mm;
	while (mm = mergeRe.exec(xml)) {
		const [from, to] = mm[1].split(":");
		const a = from ? refOf(from) : void 0;
		const b = to ? refOf(to) : a;
		if (!a || !b) continue;
		merges.push({
			r: a.r,
			c: a.c,
			rs: b.r - a.r + 1,
			cs: b.c - a.c + 1
		});
		maxRow = Math.max(maxRow, b.r + 1);
		maxCol = Math.max(maxCol, b.c + 1);
	}
	const colRe = /<col\b[^>]*>/g;
	let cm;
	while (cm = colRe.exec(xml)) {
		const min = Number(attr(cm[0], "min") || "0");
		const max = Number(attr(cm[0], "max") || String(min));
		const width = Number(attr(cm[0], "width") || "0");
		if (!Number.isFinite(width) || width <= 0) continue;
		for (let c = min - 1; c < Math.min(max, MAX_COLS); c++) cols[c] = columnPixels(width);
	}
	let fallbackRow = 0;
	const rowRe = /<row\b([^>]*)>/g;
	let rm;
	while (rm = rowRe.exec(xml)) {
		const rowRef = attr("<row " + rm[1] + ">", "r");
		const r = rowRef ? Number(rowRef) - 1 : fallbackRow;
		fallbackRow = r + 1;
		const ht = Number(attr("<row " + rm[1] + ">", "ht") || "0");
		if (ht > 0 && r < MAX_ROWS) heights[r] = Math.round(ht * 96 / 72);
		if (rm[0].endsWith("/>")) continue;
		const rowEnd = xml.indexOf("</row>", rm.index);
		if (rowEnd < 0) break;
		if (r >= MAX_ROWS) {
			truncated = true;
			rowRe.lastIndex = rowEnd;
			continue;
		}
		const body = xml.slice(rm.index + rm[0].length, rowEnd);
		let fallbackCol = 0;
		const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
		let ce;
		while (ce = cellRe.exec(body)) {
			const cellAttr = ce[1];
			const content = ce[2] || "";
			const refMatch = /\br="([A-Za-z]+\d+)"/.exec(cellAttr);
			const c = colIndex(refMatch ? refMatch[1] : void 0, fallbackCol);
			fallbackCol = c + 1;
			if (c >= MAX_COLS) {
				truncated = true;
				continue;
			}
			const t = /\bt="([^"]*)"/.exec(cellAttr)?.[1];
			const style = styles[Number(/\bs="(\d+)"/.exec(cellAttr)?.[1] || "0")];
			const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(content);
			const rawV = vMatch ? decodeXml(vMatch[1]) : "";
			let cell;
			if (t === "s") cell = { v: shared[Number(rawV)] ?? "" };
			else if (t === "inlineStr") cell = { v: textOf(content, "t") };
			else if (t === "str") cell = { v: rawV };
			else if (t === "b") cell = rawV === "" ? void 0 : {
				v: rawV === "1" ? "TRUE" : "FALSE",
				a: style?.align || "c"
			};
			else if (t === "e") cell = rawV === "" ? void 0 : { v: rawV };
			else if (rawV !== "") {
				const num = Number(rawV);
				cell = {
					v: style?.date === true && Number.isFinite(num) ? serialToText(num) : rawV,
					a: style?.align || (Number.isFinite(num) ? "r" : void 0)
				};
			}
			if (!cell) continue;
			if (style?.align) cell.a = style.align;
			if (cell.v === "") continue;
			let row = grid.get(r);
			if (!row) {
				row = /* @__PURE__ */ new Map();
				grid.set(r, row);
			}
			row.set(c, cell);
			if (r + 1 > maxRow) maxRow = r + 1;
			if (c + 1 > maxCol) maxCol = c + 1;
		}
		rowRe.lastIndex = rowEnd;
	}
	if (maxRow > MAX_ROWS) {
		maxRow = MAX_ROWS;
		truncated = true;
	}
	if (maxCol > MAX_COLS) {
		maxCol = MAX_COLS;
		truncated = true;
	}
	if (maxRow * maxCol > MAX_CELLS) {
		maxRow = Math.max(1, Math.floor(MAX_CELLS / Math.max(1, maxCol)));
		truncated = true;
	}
	const rows = [];
	for (let r = 0; r < maxRow; r++) {
		const src = grid.get(r);
		const out = [];
		for (let c = 0; c < maxCol; c++) out.push(src?.get(c) ?? "");
		rows.push(out);
	}
	return {
		rows,
		rowCount: maxRow,
		colCount: maxCol,
		cols: cols.length ? cols : void 0,
		heights: heights.length ? heights : void 0,
		merges: merges.length ? merges : void 0,
		truncated
	};
}
function parseXlsx(buf) {
	const zip = readZip(buf);
	const wb = zip.get("xl/workbook.xml");
	if (!wb) throw new Error("不是有效的 xlsx：缺少 workbook");
	const wbXml = wb.toString("utf8");
	const relsXml = zip.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
	const relTarget = /* @__PURE__ */ new Map();
	const relRe = /<Relationship\b[^>]*>/g;
	let m;
	while (m = relRe.exec(relsXml)) {
		const id = attr(m[0], "Id");
		const target = attr(m[0], "Target");
		if (id && target) relTarget.set(id, target);
	}
	const shared = [];
	const sst = zip.get("xl/sharedStrings.xml");
	if (sst) {
		const xml = sst.toString("utf8").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
		const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
		while (m = siRe.exec(xml)) shared.push(textOf(m[1], "t"));
	}
	const styles = cellStyles(zip);
	const sheetTags = [];
	const sheetRe = /<sheet\b[^>]*>/g;
	while (m = sheetRe.exec(wbXml)) {
		const tag = m[0];
		const ridMatch = /\br:id="([^"]*)"/.exec(tag);
		sheetTags.push({
			name: attr(tag, "name") || `Sheet${sheetTags.length + 1}`,
			rid: ridMatch ? ridMatch[1] : void 0,
			hidden: attr(tag, "state") === "hidden"
		});
	}
	const sheets = [];
	let truncated = false;
	for (const sheet of sheetTags) {
		if (sheet.hidden) continue;
		const target = sheet.rid ? relTarget.get(sheet.rid) : void 0;
		if (!target) continue;
		const key = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
		const xml = zip.get(key)?.toString("utf8");
		if (!xml) continue;
		const parsed = parseSheet(xml, shared, styles);
		if (parsed.truncated) truncated = true;
		sheets.push({
			name: sheet.name,
			...parsed
		});
	}
	if (sheets.length === 0) sheets.push({
		name: "Sheet1",
		rows: [],
		rowCount: 0,
		colCount: 0
	});
	return {
		sheets,
		truncated
	};
}
// src/routes.ts
/**
* dsh-library host 半 HTTP 路由：/dsh-library/*（同源）。
*
* 挂载方式对齐 dsh-doclib 的 webServer.prefix 模式（2026-11-18 已验证其可用）。
* 安全对齐宿主 open-in-app 的做法：每条请求先过 ctx.connection.admit
* （DSH 0.2.3+；旧版继续使用 requestRejection），Host/Origin 栅栏 403 +
* 浏览器会话认证 401，防 DNS rebinding 与跨站调用；connection 服务缺失时退回同源校验兜底。
* 提供资料库面板所需的最小数据面：
*   GET  /tree              递归目录树（跳过 .dsh-library）
*   GET  /file?path=rel     读文本文件内容（限文本后缀与大小）
*   GET  /pending           待确认队列
*   POST /pending/resolve   接受/拒绝一条待确认修改
*   GET  /root              库根绝对路径
*/
/** 插件版本号：读包内 package.json，避免客户端另抄一份。 */
const PLUGIN_VERSION = (() => {
	try {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		return typeof pkg.version === "string" ? pkg.version : "";
	} catch {
		return "";
	}
})();
/** 页面内可预览的文本后缀；其余一律提示不支持预览（防二进制塞爆响应）。 */
const TEXT_EXT = /* @__PURE__ */ new Set([
	".md",
	".txt",
	".json",
	".csv",
	".html",
	".htm",
	".js",
	".mjs",
	".cjs",
	".ts",
	".tsx",
	".jsx",
	".css",
	".yml",
	".yaml",
	".toml",
	".xml",
	".svg",
	".py",
	".rs",
	".go",
	".java",
	".sh",
	".ps1",
	".bat",
	".log",
	".ini",
	".sql",
	".vue"
]);
const MAX_PREVIEW_BYTES = 524288;
const MAX_SHEET_BYTES = 20971520;
/** 最小合法 Office 模板（stored zip）：新建 .docx/.xlsx/.pptx 时落盘为可打开的空文件。 */
const OFFICE_TEMPLATES = {
	docx: "UEsDBBQAAAAAAAAAAAB5bjPXrQEAAK0BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbDw/eG1sIHZlcnNpb249IjEuMCIgZW5jb2Rpbmc9IlVURi04IiBzdGFuZGFsb25lPSJ5ZXMiPz48VHlwZXMgeG1sbnM9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9wYWNrYWdlLzIwMDYvY29udGVudC10eXBlcyI+PERlZmF1bHQgRXh0ZW5zaW9uPSJyZWxzIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLXBhY2thZ2UucmVsYXRpb25zaGlwcyt4bWwiLz48RGVmYXVsdCBFeHRlbnNpb249InhtbCIgQ29udGVudFR5cGU9ImFwcGxpY2F0aW9uL3htbCIvPjxPdmVycmlkZSBQYXJ0TmFtZT0iL3dvcmQvZG9jdW1lbnQueG1sIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLW9mZmljZWRvY3VtZW50LndvcmRwcm9jZXNzaW5nbWwuZG9jdW1lbnQubWFpbit4bWwiLz48L1R5cGVzPlBLAwQUAAAAAAAAAAAAm/036ikBAAApAQAACwAAAF9yZWxzLy5yZWxzPD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiIHN0YW5kYWxvbmU9InllcyI/PjxSZWxhdGlvbnNoaXBzIHhtbG5zPSJodHRwOi8vc2NoZW1hcy5vcGVueG1sZm9ybWF0cy5vcmcvcGFja2FnZS8yMDA2L3JlbGF0aW9uc2hpcHMiPjxSZWxhdGlvbnNoaXAgSWQ9InJJZDEiIFR5cGU9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9vZmZpY2VEb2N1bWVudC8yMDA2L3JlbGF0aW9uc2hpcHMvb2ZmaWNlRG9jdW1lbnQiIFRhcmdldD0id29yZC9kb2N1bWVudC54bWwiLz48L1JlbGF0aW9uc2hpcHM+UEsDBBQAAAAAAAAAAACZCVxZrgAAAK4AAAARAAAAd29yZC9kb2N1bWVudC54bWw8P3htbCB2ZXJzaW9uPSIxLjAiIGVuY29kaW5nPSJVVEYtOCIgc3RhbmRhbG9uZT0ieWVzIj8+PHc6ZG9jdW1lbnQgeG1sbnM6dz0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL3dvcmRwcm9jZXNzaW5nbWwvMjAwNi9tYWluIj48dzpib2R5Pjx3OnAvPjwvdzpib2R5Pjwvdzpkb2N1bWVudD5QSwECFAAUAAAAAAAAAAAAeW4z160BAACtAQAAEwAAAAAAAAAAAAAAAAAAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUABQAAAAAAAAAAACb/TfqKQEAACkBAAALAAAAAAAAAAAAAAAAAN4BAABfcmVscy8ucmVsc1BLAQIUABQAAAAAAAAAAACZCVxZrgAAAK4AAAARAAAAAAAAAAAAAAAAADADAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAAANBAAAAAA=",
	xlsx: "UEsDBBQAAAAAAAAAAABuYbgNLQIAAC0CAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbDw/eG1sIHZlcnNpb249IjEuMCIgZW5jb2Rpbmc9IlVURi04IiBzdGFuZGFsb25lPSJ5ZXMiPz48VHlwZXMgeG1sbnM9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9wYWNrYWdlLzIwMDYvY29udGVudC10eXBlcyI+PERlZmF1bHQgRXh0ZW5zaW9uPSJyZWxzIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLXBhY2thZ2UucmVsYXRpb25zaGlwcyt4bWwiLz48RGVmYXVsdCBFeHRlbnNpb249InhtbCIgQ29udGVudFR5cGU9ImFwcGxpY2F0aW9uL3htbCIvPjxPdmVycmlkZSBQYXJ0TmFtZT0iL3hsL3dvcmtib29rLnhtbCIgQ29udGVudFR5cGU9ImFwcGxpY2F0aW9uL3ZuZC5vcGVueG1sZm9ybWF0cy1vZmZpY2Vkb2N1bWVudC5zcHJlYWRzaGVldG1sLnNoZWV0Lm1haW4reG1sIi8+PE92ZXJyaWRlIFBhcnROYW1lPSIveGwvd29ya3NoZWV0cy9zaGVldDEueG1sIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLW9mZmljZWRvY3VtZW50LnNwcmVhZHNoZWV0bWwud29ya3NoZWV0K3htbCIvPjwvVHlwZXM+UEsDBBQAAAAAAAAAAACY2uuLJwEAACcBAAALAAAAX3JlbHMvLnJlbHM8P3htbCB2ZXJzaW9uPSIxLjAiIGVuY29kaW5nPSJVVEYtOCIgc3RhbmRhbG9uZT0ieWVzIj8+PFJlbGF0aW9uc2hpcHMgeG1sbnM9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9wYWNrYWdlLzIwMDYvcmVsYXRpb25zaGlwcyI+PFJlbGF0aW9uc2hpcCBJZD0icklkMSIgVHlwZT0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL29mZmljZURvY3VtZW50LzIwMDYvcmVsYXRpb25zaGlwcy9vZmZpY2VEb2N1bWVudCIgVGFyZ2V0PSJ4bC93b3JrYm9vay54bWwiLz48L1JlbGF0aW9uc2hpcHM+UEsDBBQAAAAAAAAAAACdbEO9GwEAABsBAAAPAAAAeGwvd29ya2Jvb2sueG1sPD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiIHN0YW5kYWxvbmU9InllcyI/Pjx3b3JrYm9vayB4bWxucz0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL3NwcmVhZHNoZWV0bWwvMjAwNi9tYWluIiB4bWxuczpyPSJodHRwOi8vc2NoZW1hcy5vcGVueG1sZm9ybWF0cy5vcmcvb2ZmaWNlRG9jdW1lbnQvMjAwNi9yZWxhdGlvbnNoaXBzIj48c2hlZXRzPjxzaGVldCBuYW1lPSJTaGVldDEiIHNoZWV0SWQ9IjEiIHI6aWQ9InJJZDEiLz48L3NoZWV0cz48L3dvcmtib29rPlBLAwQUAAAAAAAAAAAAWv2CaygBAAAoAQAAGgAAAHhsL19yZWxzL3dvcmtib29rLnhtbC5yZWxzPD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiIHN0YW5kYWxvbmU9InllcyI/PjxSZWxhdGlvbnNoaXBzIHhtbG5zPSJodHRwOi8vc2NoZW1hcy5vcGVueG1sZm9ybWF0cy5vcmcvcGFja2FnZS8yMDA2L3JlbGF0aW9uc2hpcHMiPjxSZWxhdGlvbnNoaXAgSWQ9InJJZDEiIFR5cGU9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9vZmZpY2VEb2N1bWVudC8yMDA2L3JlbGF0aW9uc2hpcHMvd29ya3NoZWV0IiBUYXJnZXQ9IndvcmtzaGVldHMvc2hlZXQxLnhtbCIvPjwvUmVsYXRpb25zaGlwcz5QSwMEFAAAAAAAAAAAAJ6MqE6cAAAAnAAAABgAAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWw8P3htbCB2ZXJzaW9uPSIxLjAiIGVuY29kaW5nPSJVVEYtOCIgc3RhbmRhbG9uZT0ieWVzIj8+PHdvcmtzaGVldCB4bWxucz0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL3NwcmVhZHNoZWV0bWwvMjAwNi9tYWluIj48c2hlZXREYXRhLz48L3dvcmtzaGVldD5QSwECFAAUAAAAAAAAAAAAbmG4DS0CAAAtAgAAEwAAAAAAAAAAAAAAAAAAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUABQAAAAAAAAAAACY2uuLJwEAACcBAAALAAAAAAAAAAAAAAAAAF4CAABfcmVscy8ucmVsc1BLAQIUABQAAAAAAAAAAACdbEO9GwEAABsBAAAPAAAAAAAAAAAAAAAAAK4DAAB4bC93b3JrYm9vay54bWxQSwECFAAUAAAAAAAAAAAAWv2CaygBAAAoAQAAGgAAAAAAAAAAAAAAAAD2BAAAeGwvX3JlbHMvd29ya2Jvb2sueG1sLnJlbHNQSwECFAAUAAAAAAAAAAAAnoyoTpwAAACcAAAAGAAAAAAAAAAAAAAAAABWBgAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sUEsFBgAAAAAFAAUARQEAACgHAAAAAA==",
	pptx: "UEsDBBQAAAAAAAAAAACe0ypcsgEAALIBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbDw/eG1sIHZlcnNpb249IjEuMCIgZW5jb2Rpbmc9IlVURi04IiBzdGFuZGFsb25lPSJ5ZXMiPz48VHlwZXMgeG1sbnM9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9wYWNrYWdlLzIwMDYvY29udGVudC10eXBlcyI+PERlZmF1bHQgRXh0ZW5zaW9uPSJyZWxzIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLXBhY2thZ2UucmVsYXRpb25zaGlwcyt4bWwiLz48RGVmYXVsdCBFeHRlbnNpb249InhtbCIgQ29udGVudFR5cGU9ImFwcGxpY2F0aW9uL3htbCIvPjxPdmVycmlkZSBQYXJ0TmFtZT0iL3BwdC9wcmVzZW50YXRpb24ueG1sIiBDb250ZW50VHlwZT0iYXBwbGljYXRpb24vdm5kLm9wZW54bWxmb3JtYXRzLW9mZmljZWRvY3VtZW50LnByZXNlbnRhdGlvbm1sLnByZXNlbnRhdGlvbi5tYWluK3htbCIvPjwvVHlwZXM+UEsDBBQAAAAAAAAAAAAbyrjuLAEAACwBAAALAAAAX3JlbHMvLnJlbHM8P3htbCB2ZXJzaW9uPSIxLjAiIGVuY29kaW5nPSJVVEYtOCIgc3RhbmRhbG9uZT0ieWVzIj8+PFJlbGF0aW9uc2hpcHMgeG1sbnM9Imh0dHA6Ly9zY2hlbWFzLm9wZW54bWxmb3JtYXRzLm9yZy9wYWNrYWdlLzIwMDYvcmVsYXRpb25zaGlwcyI+PFJlbGF0aW9uc2hpcCBJZD0icklkMSIgVHlwZT0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL29mZmljZURvY3VtZW50LzIwMDYvcmVsYXRpb25zaGlwcy9vZmZpY2VEb2N1bWVudCIgVGFyZ2V0PSJwcHQvcHJlc2VudGF0aW9uLnhtbCIvPjwvUmVsYXRpb25zaGlwcz5QSwMEFAAAAAAAAAAAAB9BM7yqAAAAqgAAABQAAABwcHQvcHJlc2VudGF0aW9uLnhtbDw/eG1sIHZlcnNpb249IjEuMCIgZW5jb2Rpbmc9IlVURi04IiBzdGFuZGFsb25lPSJ5ZXMiPz48cDpwcmVzZW50YXRpb24geG1sbnM6cD0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL3ByZXNlbnRhdGlvbm1sLzIwMDYvbWFpbiI+PHA6c2xkSWRMc3QvPjwvcDpwcmVzZW50YXRpb24+UEsDBBQAAAAAAAAAAADp+cGTmwAAAJsAAAAfAAAAcHB0L19yZWxzL3ByZXNlbnRhdGlvbi54bWwucmVsczw/eG1sIHZlcnNpb249IjEuMCIgZW5jb2Rpbmc9IlVURi04IiBzdGFuZGFsb25lPSJ5ZXMiPz48UmVsYXRpb25zaGlwcyB4bWxucz0iaHR0cDovL3NjaGVtYXMub3BlbnhtbGZvcm1hdHMub3JnL3BhY2thZ2UvMjAwNi9yZWxhdGlvbnNoaXBzIj48L1JlbGF0aW9uc2hpcHM+UEsBAhQAFAAAAAAAAAAAAJ7TKlyyAQAAsgEAABMAAAAAAAAAAAAAAAAAAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAAAAAAAAAAG8q47iwBAAAsAQAACwAAAAAAAAAAAAAAAADjAQAAX3JlbHMvLnJlbHNQSwECFAAUAAAAAAAAAAAAH0EzvKoAAACqAAAAFAAAAAAAAAAAAAAAAAA4AwAAcHB0L3ByZXNlbnRhdGlvbi54bWxQSwECFAAUAAAAAAAAAAAA6fnBk5sAAACbAAAAHwAAAAAAAAAAAAAAAAAUBAAAcHB0L19yZWxzL3ByZXNlbnRhdGlvbi54bWwucmVsc1BLBQYAAAAABAAEAAkBAADsBAAAAAA="
};
function sendJson(res, status, value) {
	const body = JSON.stringify(value);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(body),
		"cache-control": "no-store"
	});
	res.end(body);
}
/** 只接受同源请求（对齐 doclib）。 */
function sameOrigin(req) {
	const origin = req.headers.origin;
	if (typeof origin !== "string" || origin === "") return true;
	const host = req.headers.host;
	if (typeof host !== "string") return false;
	try {
		return new URL(origin).host === host;
	} catch {
		return false;
	}
}
async function readBody(req, limitBytes = 65536) {
	const chunks = [];
	let total = 0;
	for await (const chunk of req) {
		total += chunk.length;
		if (total > limitBytes) throw new Error("请求体超限");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}
/** 库内相对路径 → 绝对路径；拒绝 .. 与绝对路径注入。 */
function safeJoin(relative) {
	const abs = resolve(LIBRARY_ROOT, "." + sep + relative);
	if (!abs.startsWith(LIBRARY_ROOT.endsWith(sep) ? LIBRARY_ROOT : LIBRARY_ROOT + sep)) throw new Error("非法路径");
	return abs;
}
/** 全文检索：递归扫库内文本文件，命中行按顺序返回（上限 50 条）。 */
async function searchAll(query) {
	const hits = [];
	const needle = query.toLowerCase();
	async function walk(dir, rel) {
		if (hits.length >= 50) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (rel === "" && entry.name === "inbox") continue;
			const abs = join(dir, entry.name);
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(abs, relPath);
				if (hits.length >= 50) return;
				continue;
			}
			if (!TEXT_EXT.has(extname(abs).toLowerCase())) continue;
			let text;
			try {
				text = await readFile$1(abs, "utf8");
			} catch {
				continue;
			}
			const lines = text.split("\n");
			for (let i = 0; i < lines.length; i++) if (lines[i].toLowerCase().includes(needle)) {
				hits.push({
					path: relPath,
					lineNo: i + 1,
					line: lines[i].trim().slice(0, 200)
				});
				if (hits.length >= 50) return;
			}
		}
	}
	await walk(LIBRARY_ROOT, "");
	return hits;
}
async function buildTree(absDir, relDir, depth) {
	const entries = await readdir(absDir, { withFileTypes: true });
	const out = [];
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
		let meta = {};
		try {
			const st = await stat(join(absDir, entry.name));
			meta = {
				size: entry.isFile() ? st.size : void 0,
				mtime: st.mtimeMs
			};
		} catch {}
		if (entry.isDirectory()) {
			const node = {
				name: entry.name,
				path: rel,
				kind: "directory",
				...meta
			};
			if (depth > 0) node.children = await buildTree(join(absDir, entry.name), rel, depth - 1);
			out.push(node);
		} else if (entry.isFile()) out.push({
			name: entry.name,
			path: rel,
			kind: "file",
			...meta
		});
	}
	out.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, "zh") : a.kind === "directory" ? -1 : 1);
	return out;
}
/** 绝对路径是否为「会话日志里出现过的产物」（/read-abs、上传、分享共用的白名单）。 */
async function artifactAllowed(absPath) {
	const norm = absPath.replaceAll("\\", "/").toLowerCase();
	const { entries } = await getDerivedArtifacts();
	if (entries.some((e) => e.sourcePath.toLowerCase() === norm)) return true;
	return (await readArtifacts()).some((i) => typeof i.sourcePath === "string" && i.sourcePath.replaceAll("\\", "/").toLowerCase() === norm);
}
/** 摘录文件名：取首行去掉 markdown 标记与非法字符，最多 40 个字符。 */
function snippetStem(raw) {
	const flat = (String(raw || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "摘录").replace(/^#+\s*/, "").replace(/[*_`>[\]()]/g, "").replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
	return Array.from(flat).slice(0, 40).join("") || "摘录";
}
/**
* 解析上传目标：库内路径校验后原样返回（统一 / 分隔）；
* 会话产物（abs=true）先复制进库根（同名加序号不覆盖），返回库内相对路径。
*/
async function resolveUploadTarget(rawPath, abs) {
	if (typeof rawPath !== "string" || rawPath.trim() === "") throw new Error("参数错误");
	if (!abs) {
		const absPath = safeJoin(rawPath);
		if (!existsSync(absPath)) throw new Error("文件不存在");
		if (!statSync(absPath).isFile()) throw new Error("只能上传单个文件");
		return rawPath.replaceAll("\\", "/").replace(/^\/+/, "");
	}
	const src = rawPath.replaceAll("\\", "/");
	if (!await artifactAllowed(src)) throw new Error("路径不在会话产物白名单内");
	if (!existsSync(src)) throw new Error("源文件不存在，可能已被删除");
	const name = basename(src);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	let rel = name;
	for (let n = 1; existsSync(safeJoin(rel)); n++) {
		if (n > 500) throw new Error("同名文件过多");
		rel = `${stem}-${n}${ext}`;
	}
	await copyFile(src, safeJoin(rel));
	scheduleAutoPush();
	return rel;
}
/** 注册 /dsh-library/* 路由（webServer 存在时）。 */
function registerRoutes(ctx) {
	let connection;
	if (typeof ctx.inject === "function") ctx.inject(["connection"], (connCtx) => {
		const found = Reflect.get(connCtx, "connection");
		if (typeof found?.requestRejection === "function" || typeof found?.admit === "function") connection = found;
	});
	const rejected = (req, res) => {
		if (connection && typeof connection.admit === "function") {
			const host = req.headers.host ?? "localhost";
			const scheme = req.socket.encrypted ? "https" : "http";
			let url;
			try {
				url = new URL(req.url || "/", `${scheme}://${host}`).href;
			} catch {
				url = `${scheme}://localhost/`;
			}
			const decision = connection.admit({
				method: req.method,
				headers: req.headers,
				socket: req.socket,
				url
			});
			if (decision === void 0) {
				res.statusCode = 403;
				res.end();
				return true;
			}
			if ("rejection" in decision) {
				res.statusCode = decision.rejection;
				res.end();
				return true;
			}
			return false;
		}
		if (connection && typeof connection.requestRejection === "function") {
			const rejection = connection.requestRejection(req);
			if (rejection !== void 0) {
				res.statusCode = rejection;
				res.end();
				return true;
			}
			return false;
		}
		if (!sameOrigin(req)) {
			sendJson(res, 403, { error: "跨站请求已拒绝" });
			return true;
		}
		return false;
	};
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: "/dsh-library",
		handler: async (req, res) => {
			try {
				if (rejected(req, res)) return;
				const url = new URL(req.url || "/", "http://x");
				const route = url.pathname.replace(/^\/dsh-library/, "") || "/";
				if (route === "/root" && req.method === "GET") {
					sendJson(res, 200, { root: LIBRARY_ROOT });
					return;
				}
				if (route === "/version" && req.method === "GET") {
					sendJson(res, 200, { version: PLUGIN_VERSION });
					return;
				}
				if (route === "/notices" && req.method === "GET") {
					sendJson(res, 200, listFileNotices(Number(url.searchParams.get("since")) || 0));
					return;
				}
				if (route === "/config" && req.method === "GET") {
					sendJson(res, 200, await loadConfig());
					return;
				}
				if (route === "/config" && req.method === "POST") {
					const cfg = await saveConfig(JSON.parse(await readBody(req)));
					const maintenance = await runMaintenance().catch(() => ({
						pins: 0,
						trash: 0
					}));
					sendJson(res, 200, {
						ok: true,
						...cfg,
						maintenance
					});
					return;
				}
				if (route === "/tree" && req.method === "GET") {
					if (!existsSync(LIBRARY_ROOT)) {
						sendJson(res, 200, { items: [] });
						return;
					}
					sendJson(res, 200, { items: (await buildTree(LIBRARY_ROOT, "", 8)).filter((e) => e.name !== "inbox") });
					return;
				}
				if (route === "/metas" && req.method === "GET") {
					if (!existsSync(LIBRARY_ROOT)) {
						sendJson(res, 200, { items: {} });
						return;
					}
					const flat = {};
					const walk = (nodes) => {
						for (const n of nodes) {
							flat[n.path] = {
								size: n.size,
								mtime: n.mtime
							};
							if (n.children) walk(n.children);
						}
					};
					walk(await buildTree(LIBRARY_ROOT, "", 8));
					sendJson(res, 200, { items: flat });
					return;
				}
				if (route === "/search" && req.method === "GET") {
					const q = (url.searchParams.get("q") || "").trim();
					if (q === "") {
						sendJson(res, 200, { hits: [] });
						return;
					}
					if (!existsSync(LIBRARY_ROOT)) {
						sendJson(res, 200, { hits: [] });
						return;
					}
					sendJson(res, 200, { hits: await searchAll(q) });
					return;
				}
				if (route === "/file" && (req.method === "PUT" || req.method === "POST")) {
					const body = JSON.parse(await readBody(req, MAX_PREVIEW_BYTES));
					if (typeof body.path !== "string" || typeof body.content !== "string") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					const abs = safeJoin(body.path);
					if (!TEXT_EXT.has(extname(abs).toLowerCase())) {
						sendJson(res, 400, { error: "这个文件不支持在页面里编辑" });
						return;
					}
					await writeFile(abs, body.content, "utf8");
					scheduleAutoPush();
					sendJson(res, 200, { ok: true });
					return;
				}
				if (route === "/file" && req.method === "GET") {
					const rel = url.searchParams.get("path") || "";
					const abs = safeJoin(rel);
					if (!existsSync(abs)) {
						sendJson(res, 404, { error: "文件不存在" });
						return;
					}
					if (!TEXT_EXT.has(extname(abs).toLowerCase())) {
						sendJson(res, 200, {
							path: rel,
							kind: "binary",
							text: null
						});
						return;
					}
					if ((await (await import("node:fs/promises")).stat(abs)).size > MAX_PREVIEW_BYTES) {
						sendJson(res, 200, {
							path: rel,
							kind: "too-large",
							text: null
						});
						return;
					}
					sendJson(res, 200, {
						path: rel,
						kind: "text",
						text: await readFile$1(abs, "utf8")
					});
					return;
				}
				if (route === "/pending" && req.method === "GET") {
					sendJson(res, 200, { items: await listPending() });
					return;
				}
				if (route === "/message" && req.method === "GET") {
					const sid = url.searchParams.get("sessionId") || "";
					const text = await readUserMessageText(sid, url.searchParams.get("messageId") || "");
					if (text == null) {
						sendJson(res, 404, { error: "找不到这条消息（会话日志可能已轮转）" });
						return;
					}
					sendJson(res, 200, {
						text,
						sessionTitle: (await resolveSessionMeta(sid))?.title || ""
					});
					return;
				}
				if (route === "/snippet" && req.method === "POST") {
					const body = JSON.parse(await readBody(req, 524288));
					if (typeof body.text !== "string" || body.text.trim() === "") {
						sendJson(res, 400, { error: "没有可保存的内容" });
						return;
					}
					if (Buffer.byteLength(body.text, "utf8") > 262144) {
						sendJson(res, 413, { error: "内容过大，暂不支持存入" });
						return;
					}
					const src = body.source || {};
					let title = typeof src.sessionTitle === "string" ? src.sessionTitle : "";
					if (!title && typeof src.sessionId === "string" && src.sessionId) try {
						title = (await resolveSessionMeta(src.sessionId))?.title || "";
					} catch {
						title = "";
					}
					const stem = snippetStem(typeof body.name === "string" && body.name.trim() !== "" ? body.name : body.text);
					let rel = stem + ".md";
					for (let n = 2; existsSync(safeJoin(rel)); n++) {
						if (n > 500) {
							sendJson(res, 400, { error: "同名文件过多" });
							return;
						}
						rel = `${stem}-${n}.md`;
					}
					const when = /* @__PURE__ */ new Date();
					const pad = (x) => String(x).padStart(2, "0");
					const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
					const origin = title ? `> 摘录自 DSH 会话「${title}」 · ${stamp}` : `> 摘录于 ${stamp}`;
					await writeFile(safeJoin(rel), body.text.replace(/\s+$/, "") + "\n\n---\n\n" + origin + "\n", "utf8");
					scheduleAutoPush();
					sendJson(res, 200, {
						ok: true,
						path: rel.replaceAll("\\", "/")
					});
					return;
				}
				if (route === "/artifacts" && req.method === "GET") {
					const items = await readArtifacts();
					const metas = /* @__PURE__ */ new Map();
					for (const item of items) if (!metas.has(item.sessionId)) metas.set(item.sessionId, await resolveSessionMeta(item.sessionId));
					const ledgerPaths = new Set(items.filter((i) => i.sourcePath).map((i) => `${i.sessionId}|${i.sourcePath.replaceAll("\\", "/").toLowerCase()}`));
					const enriched = items.map((item) => {
						const meta = metas.get(item.sessionId);
						let st;
						let abs = resolve(LIBRARY_ROOT, item.libPath);
						try {
							st = statSync(abs);
						} catch {
							st = void 0;
						}
						if (!st && typeof item.sourcePath === "string") try {
							st = statSync(item.sourcePath);
							abs = item.sourcePath;
						} catch {
							st = void 0;
						}
						return {
							...item,
							ws: meta?.wsName || void 0,
							title: meta?.title || void 0,
							size: st?.isFile() ? st.size : void 0,
							mtime: st?.mtimeMs,
							abs
						};
					});
					const { entries, scanning } = await getDerivedArtifacts();
					const derived = [];
					for (const e of entries) {
						const normKey = `${e.sessionId}|${e.sourcePath.toLowerCase()}`;
						if (ledgerPaths.has(normKey)) continue;
						let st;
						try {
							st = statSync(e.sourcePath);
						} catch {
							continue;
						}
						if (!st.isFile()) continue;
						derived.push({
							...e,
							kind: "session-file",
							size: st.size,
							mtime: st.mtimeMs,
							abs: e.sourcePath
						});
					}
					sendJson(res, 200, {
						items: [...enriched, ...derived],
						scanning
					});
					return;
				}
				if (route === "/adopt" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || body.path.trim() === "") throw new Error("参数错误");
					const rel = await resolveUploadTarget(body.path, true);
					await appendArtifact({
						sessionId: typeof body.sessionId === "string" && body.sessionId ? body.sessionId : "未知会话",
						tool: "adopt",
						libPath: rel,
						sourcePath: body.path,
						kind: "relocated"
					});
					sendJson(res, 200, {
						ok: true,
						path: rel
					});
					return;
				}
				if (route === "/read-abs" && req.method === "GET") {
					const p = (url.searchParams.get("path") || "").replaceAll("\\", "/");
					if (!p || !await artifactAllowed(p)) {
						sendJson(res, 403, { error: "路径不在会话产物白名单内" });
						return;
					}
					if (!TEXT_EXT.has(extname(p).toLowerCase())) {
						sendJson(res, 200, {
							path: p,
							kind: "binary",
							text: null
						});
						return;
					}
					let st;
					try {
						st = await stat(p);
					} catch {
						sendJson(res, 404, { error: "文件不存在" });
						return;
					}
					if (st.size > MAX_PREVIEW_BYTES) {
						sendJson(res, 200, {
							path: p,
							kind: "too-large",
							text: null
						});
						return;
					}
					sendJson(res, 200, {
						path: p,
						kind: "text",
						text: await readFile$1(p, "utf8")
					});
					return;
				}
				if (route === "/sheet" && req.method === "GET") {
					const raw = (url.searchParams.get("path") || "").replaceAll("\\", "/");
					const wantsAbs = url.searchParams.get("abs") === "1";
					if (!raw) {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					let file;
					if (wantsAbs) {
						if (!await artifactAllowed(raw)) {
							sendJson(res, 403, { error: "路径不在会话产物白名单内" });
							return;
						}
						file = raw;
					} else file = safeJoin(raw);
					if (!existsSync(file)) {
						sendJson(res, 404, { error: "文件不存在" });
						return;
					}
					const ext = extname(file).toLowerCase();
					if (ext === ".xls") {
						sendJson(res, 415, { error: "旧版 .xls 暂不支持预览，可用默认应用打开" });
						return;
					}
					if (ext !== ".xlsx") {
						sendJson(res, 415, { error: "不是表格文件" });
						return;
					}
					if (statSync(file).size > MAX_SHEET_BYTES) {
						sendJson(res, 413, { error: "文件过大，暂不支持预览" });
						return;
					}
					try {
						sendJson(res, 200, parseXlsx(await readFile$1(file)));
					} catch (err) {
						sendJson(res, 422, { error: "表格解析失败：" + (err.message || String(err)) });
					}
					return;
				}
				if (route === "/open" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const p = String(body.path || "");
					const wantFolder = body.action === "folder";
					let abs;
					if (body.abs) {
						if (!p || !await artifactAllowed(p)) {
							sendJson(res, 403, { error: "路径不在会话产物白名单内" });
							return;
						}
						abs = p;
					} else try {
						abs = safeJoin(p);
					} catch {
						sendJson(res, 400, { error: "非法路径" });
						return;
					}
					if (!existsSync(abs)) {
						sendJson(res, 404, { error: "文件不存在，可能已被移动或删除" });
						return;
					}
					const { spawn } = await import("node:child_process");
					const isDir = statSync(abs).isDirectory();
					const win = process.platform === "win32";
					const cmd = win ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
					const target = win ? abs.replaceAll("/", "\\") : abs;
					const folder = win ? dirname(abs).replaceAll("/", "\\") : dirname(abs);
					const args = wantFolder && !isDir ? [folder] : [target];
					try {
						spawn(cmd, args, {
							detached: true,
							stdio: "ignore"
						}).unref();
					} catch {
						sendJson(res, 500, { error: "无法调起系统应用" });
						return;
					}
					sendJson(res, 200, { ok: true });
					return;
				}
				if (route === "/pins" && req.method === "GET") {
					sendJson(res, 200, { items: await listActivePins() });
					return;
				}
				if (route === "/pins/release" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || body.path === "") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					if (!await releasePin(body.path)) {
						sendJson(res, 404, { error: "该文件没有生效的固定引用" });
						return;
					}
					sendJson(res, 200, {
						ok: true,
						items: await listActivePins()
					});
					return;
				}
				if (route === "/pending/resolve" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.id !== "string" || body.action !== "accept" && body.action !== "reject") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					const result = await resolvePending(body.id, body.action, typeof body.reason === "string" ? body.reason : "");
					if (result.kind === "not-found") {
						sendJson(res, 404, { error: "没有找到这条待确认修改" });
						return;
					}
					if (result.kind === "busy") {
						sendJson(res, 409, {
							error: "这条修改正在落盘，请稍后刷新",
							items: await listPending()
						});
						return;
					}
					if (result.kind === "conflict") {
						sendJson(res, 409, {
							error: "原文件在审阅期间已变化，已阻止旧候选覆盖",
							items: await listPending()
						});
						return;
					}
					sendJson(res, 200, {
						ok: true,
						items: await listPending()
					});
					return;
				}
				if (route === "/mkdir" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || body.path.trim() === "") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					await mkdir(safeJoin(body.path), { recursive: true });
					scheduleAutoPush();
					sendJson(res, 200, { ok: true });
					return;
				}
				if (route === "/newfile" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const dir = body.dir && body.dir.trim() !== "" ? body.dir : "";
					const officeExt = body.type === "docx" || body.type === "xlsx" || body.type === "pptx" ? body.type : null;
					const isCsv = body.type === "csv";
					const isHtml = body.type === "html";
					const stem = officeExt ? {
						docx: "未命名文档",
						xlsx: "未命名表格",
						pptx: "未命名演示"
					}[officeExt] : isCsv ? "未命名表格" : isHtml ? "未命名网页" : "未命名文档";
					const ext = officeExt ? "." + officeExt : isCsv ? ".csv" : isHtml ? ".html" : ".md";
					let rel = "";
					let n = 1;
					for (;;) {
						const candidate = join(dir, n === 1 ? stem + ext : `${stem}-${n}${ext}`);
						if (!existsSync(safeJoin(candidate))) {
							rel = candidate;
							break;
						}
						n++;
						if (n > 500) {
							sendJson(res, 400, { error: "同名文件过多" });
							return;
						}
					}
					await mkdir(dirname(safeJoin(rel)), { recursive: true });
					if (officeExt) await writeFile(safeJoin(rel), Buffer.from(OFFICE_TEMPLATES[officeExt], "base64"));
					else {
						const template = isCsv ? "名称,数值\n示例,1\n" : isHtml ? "<!DOCTYPE html>\n<html>\n<head><meta charset=\"utf-8\"><title>未命名网页</title></head>\n<body>\n  <h1>未命名网页</h1>\n</body>\n</html>\n" : "# 未命名文档\n\n";
						await writeFile(safeJoin(rel), template, "utf8");
					}
					scheduleAutoPush();
					sendJson(res, 200, {
						ok: true,
						path: rel.replaceAll("\\", "/")
					});
					return;
				}
				if (route === "/upload" && req.method === "POST") {
					const body = JSON.parse(await readBody(req, 67108864));
					if (typeof body.name !== "string" || body.name.trim() === "" || typeof body.base64 !== "string") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					if (body.name.includes("..")) {
						sendJson(res, 400, { error: "非法文件名" });
						return;
					}
					const dir = body.dir && body.dir.trim() !== "" ? body.dir : "";
					const segs = body.name.split("/").map((s) => s.replace(/[\\/:*?"<>|]/g, "_")).filter((s) => s && s !== "." && s !== "..");
					if (segs.length === 0) {
						sendJson(res, 400, { error: "非法文件名" });
						return;
					}
					const last = segs[segs.length - 1];
					const dot = last.lastIndexOf(".");
					const stemN = dot > 0 ? last.slice(0, dot) : last;
					const extN = dot > 0 ? last.slice(dot) : "";
					let rel = "";
					let n = 1;
					for (;;) {
						const candidate = join(dir, ...segs.slice(0, -1), n === 1 ? last : `${stemN}-${n}${extN}`);
						if (!existsSync(safeJoin(candidate))) {
							rel = candidate;
							break;
						}
						n++;
						if (n > 500) {
							sendJson(res, 400, { error: "同名文件过多" });
							return;
						}
					}
					const abs = safeJoin(rel);
					await mkdir(dirname(abs), { recursive: true });
					await writeFile(abs, Buffer.from(body.base64, "base64"));
					scheduleAutoPush();
					sendJson(res, 200, {
						ok: true,
						path: rel.replaceAll("\\", "/")
					});
					return;
				}
				if (route === "/rename" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || typeof body.name !== "string" || body.name.trim() === "" || /[\\/:*?"<>|]/.test(body.name)) {
						sendJson(res, 400, { error: "名称为空或包含不允许的符号" });
						return;
					}
					const from = safeJoin(body.path);
					if (!existsSync(from)) {
						sendJson(res, 404, { error: "文件或文件夹不存在" });
						return;
					}
					const newRel = join(dirname(body.path), body.name.trim());
					await rename(from, safeJoin(newRel));
					sendJson(res, 200, {
						ok: true,
						path: newRel
					});
					return;
				}
				if (route === "/delete" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || body.path.trim() === "") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					const from = safeJoin(body.path);
					if (!existsSync(from)) {
						sendJson(res, 404, { error: "文件或文件夹不存在" });
						return;
					}
					await mkdir(TRASH_DIR, { recursive: true });
					const trashName = body.path.replaceAll("\\", "/").replaceAll("/", "%2F") + "." + Date.now() + ".trash";
					await rename(from, join(TRASH_DIR, trashName));
					scheduleAutoPush();
					sendJson(res, 200, { ok: true });
					return;
				}
				if (route === "/trash" && req.method === "GET") {
					if (!existsSync(TRASH_DIR)) {
						sendJson(res, 200, { items: [] });
						return;
					}
					const raw = (await readdir(TRASH_DIR)).filter((f) => f.endsWith(".trash"));
					const items = await Promise.all(raw.map(async (f) => {
						const base = f.slice(0, -6);
						const dot = base.lastIndexOf(".");
						const originalPath = base.slice(0, dot).replaceAll("%2F", "/");
						const deletedAt = Number(base.slice(dot + 1)) || 0;
						let kind = "file";
						let size;
						try {
							const st = statSync(join(TRASH_DIR, f));
							kind = st.isDirectory() ? "directory" : "file";
							if (kind === "file") size = st.size;
						} catch {}
						return {
							name: f,
							originalPath,
							deletedAt,
							kind,
							size
						};
					}));
					items.sort((a, b) => b.deletedAt - a.deletedAt);
					sendJson(res, 200, { items });
					return;
				}
				if (route === "/trash-restore" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const single = typeof body.name === "string" && !Array.isArray(body.names);
					const raw = Array.isArray(body.names) ? body.names : single ? [body.name] : [];
					const names = raw.filter((n) => typeof n === "string" && n.endsWith(".trash") && basename(n) === n);
					if (raw.length === 0 || names.length !== raw.length) {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					let ok = 0;
					const failed = [];
					for (const name of names) try {
						const trashFile = join(TRASH_DIR, name);
						if (!existsSync(trashFile)) {
							failed.push({
								name,
								error: "回收站里没有这个文件",
								status: 404
							});
							continue;
						}
						const base = basename(name, ".trash");
						const dot = base.lastIndexOf(".");
						const dest = safeJoin((dot > 0 ? base.slice(0, dot) : base).replaceAll("%2F", "/"));
						if (existsSync(dest)) {
							failed.push({
								name,
								error: "原位置已有同名文件，请先改名或移走后再恢复",
								status: 409
							});
							continue;
						}
						await mkdir(dirname(dest), { recursive: true });
						await rename(trashFile, dest);
						ok++;
					} catch (e) {
						failed.push({
							name,
							error: e.message || "恢复失败",
							status: 500
						});
					}
					if (single) {
						const f = failed[0];
						if (f) {
							sendJson(res, f.status, { error: f.error });
							return;
						}
						scheduleAutoPush();
						sendJson(res, 200, { ok: true });
						return;
					}
					if (ok > 0) scheduleAutoPush();
					sendJson(res, 200, {
						ok,
						failed: failed.map((f) => ({
							name: f.name,
							error: f.error
						}))
					});
					return;
				}
				if (route === "/trash-purge" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const single = typeof body.name === "string" && !Array.isArray(body.names);
					const raw = Array.isArray(body.names) ? body.names : single ? [body.name] : [];
					const names = raw.filter((n) => typeof n === "string" && n.endsWith(".trash") && basename(n) === n);
					if (raw.length === 0 || names.length !== raw.length) {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					let ok = 0;
					const failed = [];
					for (const name of names) try {
						const target = join(TRASH_DIR, name);
						if (!existsSync(target)) {
							failed.push({
								name,
								error: "回收站里没有这个文件",
								status: 404
							});
							continue;
						}
						await rm(target, {
							recursive: true,
							force: true
						});
						ok++;
					} catch (e) {
						failed.push({
							name,
							error: e.message || "删除失败",
							status: 500
						});
					}
					if (single) {
						const f = failed[0];
						if (f) {
							sendJson(res, f.status, { error: f.error });
							return;
						}
						sendJson(res, 200, { ok: true });
						return;
					}
					sendJson(res, 200, {
						ok,
						failed: failed.map((f) => ({
							name: f.name,
							error: f.error
						}))
					});
					return;
				}
				if (route === "/move" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (typeof body.path !== "string" || typeof body.targetDir !== "string") {
						sendJson(res, 400, { error: "参数错误" });
						return;
					}
					const from = safeJoin(body.path);
					if (!existsSync(from)) {
						sendJson(res, 404, { error: "文件或文件夹不存在" });
						return;
					}
					const name = basename(body.path);
					const destDir = body.targetDir === "" ? LIBRARY_ROOT : safeJoin(body.targetDir);
					if (!existsSync(destDir)) {
						sendJson(res, 404, { error: "目标文件夹不存在" });
						return;
					}
					let dest = join(destDir, name);
					if (dest !== from) {
						let n = 1;
						while (existsSync(dest)) {
							const dot = name.lastIndexOf(".");
							const stem = dot > 0 ? name.slice(0, dot) : name;
							const ext = dot > 0 ? name.slice(dot) : "";
							dest = join(destDir, `${stem}-${n}${ext}`);
							n++;
						}
						await rename(from, dest);
					}
					sendJson(res, 200, {
						ok: true,
						path: relative(LIBRARY_ROOT, dest).replaceAll("\\", "/")
					});
					return;
				}
				if (route === "/cloud/config" && req.method === "GET") {
					const cfg = await loadCloudConfig();
					if (!cfg) {
						sendJson(res, 200, { configured: false });
						return;
					}
					sendJson(res, 200, {
						configured: true,
						config: {
							...cfg,
							accessKey: cfg.accessKey,
							secretKey: "__keep__"
						}
					});
					return;
				}
				if (route === "/cloud/config" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					if (body.protocol !== "s3" && body.protocol !== "webdav" && body.protocol !== "cos") {
						sendJson(res, 400, { error: "协议只支持 s3 / cos / webdav" });
						return;
					}
					if (typeof body.endpoint !== "string" || !/^https?:\/\//.test(body.endpoint)) {
						sendJson(res, 400, { error: "地址要以 http(s):// 开头" });
						return;
					}
					const old = await loadCloudConfig();
					const cfg = {
						protocol: body.protocol,
						endpoint: body.endpoint,
						bucket: body.bucket || void 0,
						prefix: body.prefix || void 0,
						region: body.region || void 0,
						accessKey: typeof body.accessKey === "string" ? body.accessKey : old?.accessKey ?? "",
						secretKey: body.secretKey === "__keep__" || body.secretKey === void 0 ? old?.secretKey ?? "" : body.secretKey,
						autoPush: !!body.autoPush,
						pathStyle: !!body.pathStyle
					};
					if (!cfg.accessKey) {
						sendJson(res, 400, { error: "访问账号不能为空" });
						return;
					}
					await saveCloudConfig(cfg);
					scheduleAutoPush();
					sendJson(res, 200, { ok: true });
					return;
				}
				if (route === "/cloud/test" && req.method === "POST") {
					const cfg = await loadCloudConfig();
					if (!cfg) {
						sendJson(res, 400, { error: "还没配置云同步" });
						return;
					}
					sendJson(res, 200, await testCloud(cfg));
					return;
				}
				if (route === "/cloud/status" && req.method === "GET") {
					const cfg = await loadCloudConfig();
					sendJson(res, 200, {
						configured: !!cfg,
						autoPush: !!cfg?.autoPush,
						status: cloudSyncStatus()
					});
					return;
				}
				if (route === "/cloud/sync" && req.method === "POST") {
					const cfg = await loadCloudConfig();
					if (!cfg) {
						sendJson(res, 400, { error: "还没配置云同步" });
						return;
					}
					markSyncStarted();
					try {
						const r = await syncNow(cfg);
						markSyncResult(r);
						sendJson(res, 200, r);
					} catch (e) {
						markSyncFailed(e instanceof Error ? e.message : String(e));
						throw e;
					}
					return;
				}
				if (route === "/cloud/push" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const cfg = await loadCloudConfig();
					if (!cfg) {
						sendJson(res, 400, { error: "还没配置云同步，请先打开「云同步」填写 COS 信息" });
						return;
					}
					const relKey = await resolveUploadTarget(body.path, body.abs === true);
					await pushFile(cfg, relKey);
					sendJson(res, 200, {
						ok: true,
						path: relKey
					});
					return;
				}
				if (route === "/share" && req.method === "POST") {
					const body = JSON.parse(await readBody(req));
					const cfg = await loadCloudConfig();
					if (!cfg) {
						sendJson(res, 400, { error: "还没配置云同步，请先打开「云同步」填写 COS 信息" });
						return;
					}
					const relKey = await resolveUploadTarget(body.path, body.abs === true);
					await pushFile(cfg, relKey);
					sendJson(res, 200, {
						ok: true,
						url: presignCosGet(cfg, relKey, 604800),
						expiresDays: 7
					});
					return;
				}
				res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "unknown route" }));
			} catch (error) {
				sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
			}
		}
	}), "dsh-library: routes");
}
/**
* `/save` 命令用：把某会话最近一条产物收进资料库。
* 已是库内副本的直接返回；库外源文件复制进库根并记台账。找不到返回 null。
*/
async function adoptLatestArtifact(sessionId) {
	const items = (await readArtifacts()).filter((i) => i && i.sessionId === sessionId);
	if (!items.length) return null;
	items.sort((a, b) => (Date.parse(String(b.time)) || 0) - (Date.parse(String(a.time)) || 0));
	for (const item of items) {
		const libPath = typeof item.libPath === "string" ? item.libPath : "";
		if (libPath && existsSync(resolve(LIBRARY_ROOT, libPath))) return {
			path: libPath,
			name: basename(libPath)
		};
		const sourcePath = typeof item.sourcePath === "string" ? item.sourcePath : "";
		if (sourcePath && existsSync(sourcePath)) try {
			const rel = await resolveUploadTarget(sourcePath, true);
			await appendArtifact({
				sessionId,
				tool: "adopt",
				libPath: rel,
				sourcePath,
				kind: "relocated"
			});
			return {
				path: rel,
				name: basename(rel)
			};
		} catch {}
	}
	return null;
}
// src/query.ts
const MAX_LIMIT = 200;
const MAX_SUMMARY_BYTES = 65536;
const MAX_OUTLINE_BYTES = 1048576;
function globRegex(pattern) {
	const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
	return new RegExp("^" + source + "$", "i");
}
async function walk(root, rel, out) {
	const entries = await readdir(resolve(root, "." + sep + rel), { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === ".dsh-library" || entry.isSymbolicLink()) continue;
		const childRel = rel ? rel + "/" + entry.name : entry.name;
		if (entry.isDirectory()) await walk(root, childRel, out);
		else if (entry.isFile()) {
			const info = await stat(resolve(root, "." + sep + childRel));
			out.push({
				path: childRel,
				name: entry.name,
				extension: extname(entry.name).toLowerCase(),
				size: info.size,
				mtime: info.mtime.toISOString()
			});
		}
	}
}
function summaryText(buffer, path, headLines, complete) {
	let text = "";
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
	} catch {
		return {
			path,
			head: "",
			size: buffer.length,
			truncated: complete
		};
	}
	const lines = text.split(/\r?\n/);
	const headText = lines.slice(0, headLines).join("\n");
	const headBuffer = Buffer.from(headText, "utf8");
	const head = new TextDecoder().decode(headBuffer.subarray(0, MAX_SUMMARY_BYTES));
	const outline = extname(path).toLowerCase() === ".md" ? lines.flatMap((line, index) => {
		const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
		return match ? [{
			level: match[1].length,
			text: match[2],
			line: index + 1
		}] : [];
	}) : void 0;
	return {
		path,
		head,
		...outline ? { outline } : {},
		size: buffer.length,
		truncated: !complete || lines.length > headLines || headBuffer.length > MAX_SUMMARY_BYTES
	};
}
function createLibraryQueryService() {
	return {
		async search(query = {}) {
			const start = libraryRelativePath(query.dir ?? "", true);
			const startReal = await realLibraryPath(start.abs, true);
			if (!(await stat(startReal)).isDirectory()) throw new Error("查询目录不存在或不是目录");
			const matcher = query.namePattern ? globRegex(query.namePattern) : null;
			const range = query.mtimeRange;
			const from = range ? Date.parse(range[0]) : NaN;
			const to = range ? Date.parse(range[1]) : NaN;
			if (range && (!Number.isFinite(from) || !Number.isFinite(to) || from > to)) throw new Error("修改时间范围无效");
			const all = [];
			await walk(LIBRARY_ROOT, start.rel, all);
			const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? 50)));
			const items = all.filter((item) => !matcher || matcher.test(item.name)).filter((item) => !range || Date.parse(item.mtime) >= from && Date.parse(item.mtime) <= to).sort((a, b) => a.path.localeCompare(b.path));
			const offset = query.cursor ? items.findIndex((item) => item.path === query.cursor) + 1 : 0;
			const page = items.slice(Math.max(0, offset), Math.max(0, offset) + limit);
			const nextCursor = offset + limit < items.length && page.length ? page[page.length - 1].path : void 0;
			return {
				items: page,
				...nextCursor ? { nextCursor } : {}
			};
		},
		async getSummary(path, options = {}) {
			const target = libraryRelativePath(path);
			const targetReal = await realLibraryPath(target.abs);
			const info = await stat(targetReal);
			if (!info.isFile()) throw new Error("目标不是文件");
			const headLines = Math.min(200, Math.max(1, Math.floor(options.headLines ?? 40)));
			const handle = await open(targetReal, "r");
			try {
				const length = Math.min(info.size, MAX_OUTLINE_BYTES);
				const buffer = Buffer.alloc(length);
				await handle.read(buffer, 0, length, 0);
				return {
					...summaryText(buffer, target.rel, headLines, info.size <= MAX_OUTLINE_BYTES),
					size: info.size
				};
			} finally {
				await handle.close();
			}
		}
	};
}
// src/tools.ts
const SEARCH_PARAMETERS = {
	type: "object",
	properties: {
		namePattern: { type: "string" },
		dir: { type: "string" },
		mtimeRange: {
			type: "array",
			items: { type: "string" },
			minItems: 2,
			maxItems: 2
		},
		cursor: { type: "string" },
		limit: { type: "integer" }
	},
	required: [],
	additionalProperties: false
};
const SUMMARY_PARAMETERS = {
	type: "object",
	properties: {
		path: { type: "string" },
		headLines: { type: "integer" }
	},
	required: ["path"],
	additionalProperties: false
};
function validate(schema, value, path, violations) {
	const type = schema.type;
	if (type === "object") {
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			violations.push(path + " 必须是对象");
			return;
		}
		const record = value;
		for (const key of schema.required ?? []) if (!Object.hasOwn(record, key)) violations.push(path + "." + key + " 为必填项");
		const properties = schema.properties ?? {};
		for (const [key, item] of Object.entries(record)) {
			if (!Object.hasOwn(properties, key)) {
				if (schema.additionalProperties === false) violations.push(path + "." + key + " 不是允许的参数");
				continue;
			}
			validate(properties[key], item, path + "." + key, violations);
		}
		return;
	}
	if (type === "array") {
		if (!Array.isArray(value)) {
			violations.push(path + " 必须是数组");
			return;
		}
		if (schema.minItems !== void 0 && value.length < schema.minItems) violations.push(path + " 元素不足");
		if (schema.maxItems !== void 0 && value.length > schema.maxItems) violations.push(path + " 元素过多");
		value.forEach((item, index) => validate(schema.items, item, path + "[" + index + "]", violations));
		return;
	}
	if (type === "string" && typeof value !== "string") violations.push(path + " 必须是字符串");
	if (type === "integer" && (typeof value !== "number" || !Number.isInteger(value))) violations.push(path + " 必须是整数");
}
function checked(parameters, args, run) {
	const violations = [];
	validate(parameters, args, "$", violations);
	if (violations.length) return Promise.reject(/* @__PURE__ */ new Error("参数校验失败：" + violations.join("；")));
	return run();
}
function render(_args, value) {
	return [{
		type: "text",
		text: JSON.stringify(value) ?? "null"
	}];
}
function registerLibraryTools(ctx, query) {
	const definitions = [{
		name: "library_search",
		description: "按库内相对目录、文件名 glob 和修改时间查询 dsh-library 文件元数据，支持分页。",
		parameters: SEARCH_PARAMETERS,
		output: {
			schema: {},
			render
		},
		isConcurrencySafe: () => true,
		execute: (args) => checked(SEARCH_PARAMETERS, args, () => query.search({
			namePattern: args.namePattern,
			dir: args.dir,
			mtimeRange: args.mtimeRange,
			cursor: args.cursor,
			limit: args.limit
		}))
	}, {
		name: "library_get_summary",
		description: "读取 dsh-library 库内文件的受限摘要、Markdown 大纲和大小，不返回完整文件。",
		parameters: SUMMARY_PARAMETERS,
		output: {
			schema: {},
			render
		},
		isConcurrencySafe: () => true,
		execute: (args) => checked(SUMMARY_PARAMETERS, args, () => query.getSummary(args.path, { headLines: args.headLines }))
	}];
	const disposers = [];
	try {
		for (const definition of definitions) disposers.push(ctx.tools.register(definition));
	} catch {
		for (const dispose of disposers.reverse()) dispose();
		return;
	}
	ctx.effect?.(() => () => {
		for (const dispose of disposers.reverse()) dispose();
	});
}
// src/feedback.ts
const deliveries = /* @__PURE__ */ new WeakMap();
function failed(result) {
	return !!result && typeof result === "object" && ("isError" in result && result.isError === true || "error" in result);
}
function toolPath(args) {
	if (!args || typeof args !== "object") return "";
	const record = args;
	for (const key of [
		"path",
		"file_path",
		"filePath",
		"target",
		"targetPath",
		"filename"
	]) if (typeof record[key] === "string") return record[key];
	return "";
}
async function appendRejectionFeedback(exec, result, accepted) {
	if (!accepted || typeof accepted !== "object" || accepted.kind !== "accept") return accepted;
	if (Object.hasOwn(accepted, "value") || failed(result)) return accepted;
	const libraryTool = exec.name === "library_search" || exec.name === "library_get_summary";
	const target = toolPath(exec.arguments);
	if (!libraryTool && (!target || !isInsideLibrary(target))) return accepted;
	const sessionId = sessionIdOf(exec.agent);
	const feedback = await rejectionFeedback(sessionId);
	if (!feedback.length) return accepted;
	const text = "资料库待确认反馈：用户此前拒绝了以下修改。后续提交前请考虑拒绝理由，避免重复同类修改。\n" + feedback.map((item) => `- ${item.path}（${item.id.slice(0, 8)}）：${item.reason}`).join("\n");
	const original = accepted;
	if (libraryTool) {
		const value = result.value;
		if (!value || typeof value !== "object" || Array.isArray(value)) return accepted;
		deliveries.set(exec, {
			sessionId,
			ids: feedback.map((item) => item.id),
			text,
			canonical: true
		});
		const { content: _content, ...decision } = original;
		return {
			...decision,
			kind: "accept",
			value: {
				...value,
				rejectionFeedback: feedback
			}
		};
	}
	const source = result;
	const content = Array.isArray(original.content) ? original.content : Array.isArray(source.content) ? source.content : [];
	deliveries.set(exec, {
		sessionId,
		ids: feedback.map((item) => item.id),
		text,
		canonical: false
	});
	return {
		...original,
		kind: "accept",
		content: [...content, {
			type: "text",
			text
		}]
	};
}
async function completeRejectionFeedback(exec, result) {
	const delivery = deliveries.get(exec);
	if (!delivery || result.isError) return;
	if (!(delivery.canonical ? delivery.ids.every((id) => result.value?.rejectionFeedback?.some((item) => item.id === id)) : result.content?.some((block) => block.type === "text" && block.text === delivery.text))) return;
	deliveries.delete(exec);
	await markFeedbackDelivered(delivery.sessionId, delivery.ids);
}
// src/index.ts
/**
* dsh-library host 半。
*
* 挂载点（需求文档第 6 节，2026-11-18 已对宿主 0.2.2-rc.3 源码验证）：
* - `tools/pre-execute`（waterfall）：写入分级裁决——库内修改转待确认，其余放行
* - `tools/post-execute`：库外产出归位副本到 inbox/
*
* 启动即初始化库目录（原地收编，不覆盖已有内容）。
*/
/** cordis 插件身份；inject 声明依赖 tools 服务，缺失时插件不挂载。 */
const name = "dsh-library";
const inject = ["tools"];
/** 定期维护间隔：回收站过期条目与 pin 快照。 */
const MAINTENANCE_INTERVAL_MS = 216e5;
async function apply(ctx) {
	await initLibrary();
	const queryService = createLibraryQueryService();
	ctx.provide("dsh-library.query", queryService);
	ctx.provide("dsh-library.classify", createLibraryClassifyService());
	registerLibraryTools(ctx, queryService);
	runMaintenance().catch(() => {});
	if (typeof ctx.effect === "function") ctx.effect(() => {
		const timer = setInterval(() => {
			runMaintenance().catch(() => {});
		}, MAINTENANCE_INTERVAL_MS);
		timer.unref?.();
		return () => clearInterval(timer);
	});
	if (typeof ctx.inject === "function") ctx.inject(["webServer"], (webCtx) => registerRoutes(webCtx));
	if (typeof ctx.inject === "function") ctx.inject(["commands"], (cmdsCtx) => {
		const register = cmdsCtx?.commands?.register;
		if (typeof register !== "function") return;
		const dispose = register.call(cmdsCtx.commands, {
			name: "save",
			description: "把本会话最近产生的文件收进资料库",
			handler: async (invocation) => {
				const sessionId = invocation?.agent?.id ? String(invocation.agent.id) : "";
				if (!sessionId) return {
					kind: "error",
					text: "拿不到当前会话"
				};
				try {
					const hit = await adoptLatestArtifact(sessionId);
					return hit ? {
						kind: "success",
						text: `已收进资料库：${hit.name}`
					} : {
						kind: "error",
						text: "这个会话还没有可收的产物"
					};
				} catch (err) {
					return {
						kind: "error",
						text: "收进资料库失败：" + (err instanceof Error ? err.message : String(err))
					};
				}
			}
		});
		if (typeof dispose === "function" && typeof cmdsCtx.effect === "function") cmdsCtx.effect(() => dispose);
	});
	ctx.on("tools/pre-execute", async (exec, next) => {
		const decision = await preExecute(exec);
		if (decision.kind === "deny") return {
			kind: "deny",
			reason: decision.reason
		};
		return next();
	});
	ctx.on("tools/result", async (exec, result) => completeRejectionFeedback(exec, result));
	ctx.on("tools/post-execute", async (exec, result, next) => {
		const accepted = await next();
		try {
			await postExecute(exec, isFailure(result));
		} catch {}
		return appendRejectionFeedback(exec, result, accepted);
	});
}
export { apply, inject, name };
