// src/canvasPanel.ts
// The CFIWV canvas: the webview beside the editor that shows what you attached.
//
// Nothing on this canvas is inferred from a parser. Nodes exist because the user
// attached a function (CodeLens "⊕ 接入画布", Alt+Space or the context menu); edges
// and groups exist because the user drew them. The data lives in
// `.cfiwv/groups.yaml` (nodes / symbols / groups / edges) and `.cfiwv/local/layout.json`
// (node positions), so a picture survives a reload and can be committed with the code.
//
// The webview itself is `media/canvas/*` bundled to `media/dist/canvas.js` by
// `scripts/build-canvas.js`; the message contract is implemented on both sides.

import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    addEdge,
    addNode,
    createGroupInMap,
    deleteGroupInMap,
    GROUPS_SCHEMA,
    loadMapDoc,
    MapWriteError,
    removeEdge,
    removeNode,
    moveNodeToGroup,
    saveGroups,
    replaceCanvasDoc,
    updateAnnotation,
    updateEdge,
    updateGroupInMap,
    isGroupRef,
    groupRefId,
    symbolsOf,
    type CanvasDoc,
    type GroupBox,
    type HandleSide,
    type StoredEdge,
    type SymbolAnnotation,
} from './core/groups';
import { LAYOUT_SCHEMA, layoutPath, loadLayout, mergeLayout, pruneLayout, writeLayout, type Point } from './core/layout';
import { compactViewFor, foldedModulesFor, hiddenBandsFor, loadView, saveView, type ViewDoc } from './core/view';
import { isArchLayoutKey } from './core/archKeys';
import { DEFAULT_INTERVAL_MS, fromV1, type PlayScene } from './core/playback';
import { isViewKind, projectStep, projectView, renderMermaid, type ViewSpec } from './core/viewProject';
import { explain, searchAnchors, type ExplainResult } from './core/explain';
import { loadStaticGraph, normalizeStaticEvidence } from './core/staticGraph';
import { SCENES_SCHEMA, loadScenes, validateScenes } from './core/scenes';
import { prepareScene, type SceneDraft } from './core/sceneDraft';
import { SCENES_SCHEMA_V2, isScenesV2, loadScenes2, validateScenes2 } from './core/scenes2';
import { loadArchitectures, validateArchitectures } from './core/architectures';
import {
    appendView,
    buildFrameView,
    checkSceneViews,
    loadViews,
    nextFrameViewId,
    sanitizeViewId,
    uniqueViewId,
    validateViews,
    viewYaml,
    VIEWS_SCHEMA,
    type ViewDef,
} from './core/views';
import { normaliseViewRect, viewWindowDoc, type ViewRect } from './core/viewWindow';
import { buildLiftIndex } from './core/lift';
import { drawioFromModel, droppedEdges } from './core/exportDrawio';
import { bandIdsOf, buildCanvasModel, type CanvasLevel, type CanvasModel } from './core/canvasModel';
import { leafQName, parseTrailSym, QNAME_SEP, shortQName } from './core/sym';
import { definitionAt } from './lang/focus';
import type { FocusInfo } from './lang/types';
import { objectAt } from './lang/objects';
import { forDocument, symbolId } from './lang/registry';
import {
    buildNodeContext,
    computeMapHash,
    DEFAULT_SNIPPET_LINES,
    MAX_SNIPPET_LINES,
    type NodeContextPayload,
} from './mcp/nodeContext';
import { writeSelection as writeSelectionFiles } from './mcp/selection';
import { projectFile, searchSources, sourceLocation, textRevision, verifyCitation } from './core/evidence';
import { workbenchModel, acceptProposal, inspectWalk, cardLocation, revisionOf, moduleStub } from './core/workbench';
import { isStepReplyId, stepReplyPath, stepGuidePath } from './core/increment';
import { findCfiwvRoots, resolveCfiwvRoot, isCfiwvRoot } from './core/workspaceRoot';

/** What a CodeLens (or the editor) asks us to attach. */
export interface AttachTarget {
    file?: string;
    line?: number;
    label?: string;
}

type AnnotationPatch = {
    label?: string | null;
    note?: string | null;
    color?: string | null;
    className?: string | null;
    file?: string | null;
    line?: number | null;
    kind?: string | null;
};

interface EditSnapshot {
    doc: CanvasDoc;
    positions: Record<string, Point>;
}

/** Messages that mutate groups.yaml / layout.json; each one is undoable as a unit. */
const EDIT_MESSAGES = new Set<string>([
    'acceptProposal',
    'connect',
    'reconnect',
    'updateEdge',
    'moveNode',
    'createGroup',
    'deleteSelection',
    'updateAnnotation',
    'updateGroup',
    // attaching a function writes nodes/symbols/edges; a drag writes layout positions.
    'pickFunction',
    'addNodeId',
    'saveLayout',
]);

type IncomingMessage =
    | { type:'searchSources'; requestId:string; query:string; choose?:boolean; reset?:boolean }
    | { type: 'acceptProposal'; citationRequest?:string; mapRoot?:string; revision: string; actions: unknown; scope?: import('./core/increment').Scope }
    | { type: 'draftScene'; draft: SceneDraft; revision?: string }
    | { type: 'cardSource'; id:string }
    | { type: 'walkEvidence'; id: string; step?: number }
    | { type: 'propose'; prompt: string; replyId?: string; guide?: string }
    | { type: 'cancelStep'; replyId: string }
    | { type: 'stub'; module: string; file: string; preview?: string; revision: string }
    | { type: 'ready' }
    | { type: 'openLocation'; sym?: string }
    | { type: 'connect'; from?: string; to?: string; fromHandle?: HandleSide; toHandle?: HandleSide }
    | {
          type: 'reconnect';
          from?: string;
          to?: string;
          fromHandle?: HandleSide;
          toHandle?: HandleSide;
          oldFrom?: string;
          oldTo?: string;
      }
    | { type: 'pickFunction'; from?: string; fromHandle?: HandleSide; at?: Point }
    | { type: 'addNodeId'; at?: Point }
    | {
          type: 'updateEdge';
          from?: string;
          to?: string;
          patch?: { label?: string | null; color?: string | null; kind?: 'manual' | 'confirmed' | null; rationale?: string | null; evidence?: string | null };
      }
    | { type: 'moveNode'; sym?: string; groupId?: string | null }
    | { type: 'createGroup'; members?: string[]; title?: string | null; color?: string | null }
    | { type: 'deleteSelection'; nodes?: string[]; edges?: string[] }
    | { type: 'updateAnnotation'; sym?: string; patch?: AnnotationPatch }
    | {
          type: 'updateGroup';
          id?: string;
          patch?: { title?: string | null; color?: string | null; description?: string | null };
      }
    | { type: 'saveLayout'; positions?: Record<string, Point> }
    | { type: 'enterGroup'; id?: string; childId?: string }
    | { type: 'leaveGroup' }
    | { type: 'gotoGroup'; groupId?: string }
    | { type: 'setLevel'; level?: number; parentGroupId?: string }
    | { type: 'setVisibleBands'; visible?: string[]; folded?: string[]; compact?: boolean }
    | { type: 'setCompactView'; compact?: boolean }
    | { type: 'saveImage'; dataUrl?: string; name?: string }
    | { type: 'renderView'; sceneId?: string; stepIndex?: number; kind?: string; viewId?: string }
    | { type: 'createFrameView'; sceneId?: string; stepIndex?: number; kind?: string }
    | { type: 'saveViewWindow'; rect?: { x?: number; y?: number; width?: number; height?: number } }
    | { type: 'refresh' }
    | { type: 'undo' }
    | { type: 'redo' }
    | { type: 'saveDrawio'; name?: string }
    | { type: 'explain'; anchor?: string }
    | { type: 'explainStep'; id?: string }
    | { type: 'explainSearch'; query?: string }
    | { type: 'selectionChanged'; nodeIds?: string[]; edgeIds?: string[] }
    | { type: 'error'; message?: string };

const EMPTY_DOC: CanvasDoc = { schema: GROUPS_SCHEMA, nodes: [], symbols: {}, groups: [], edges: [] };
const SAVE_LAYOUT_DELAY_MS = 500;

export class CanvasPanel implements vscode.Disposable {
    private panel?: vscode.WebviewPanel;
    private doc: CanvasDoc = EMPTY_DOC;
    private positions: Record<string, Point> = {};
    private level: CanvasLevel = 0;
    private parentGroupId?: string;
    /** Drill-down stack, so Esc/leaveGroup walks back exactly where you came from. */
    private readonly stack: Array<{ level: CanvasLevel; parentGroupId?: string }> = [];
    private layoutTimer?: ReturnType<typeof setTimeout>;
    /** The active single-step proposal file watcher (one round at a time). */
    private stepReplyWatch?: { replyId: string; timer: ReturnType<typeof setInterval>; guide?: string };
    /** One-line hint shown in the status bar after a layout-schema upgrade. */
    private layoutNote?: string;
    /** Raw parse failure from the last reload(); surfaced in the webview as a sticky banner. */
    private loadError?: string;
    private view: ViewDoc = { schema: 'cfiwv-view/1', visible: {} };
    /** Scenes already upgraded to the v2 player contract, for step projections. */
    private playScenes: PlayScene[] = [];
    /** Authored diagrams from `.cfiwv/views.yaml` (valid views only). */
    private views: ViewDef[] = [];
    private lastExplain?: ExplainResult;
    private focusGroupId?: string;
    private pendingLayout: Record<string, Point> = {};
    /** Snapshots of the last user edit; `pendingEdit` is captured before the switch runs. */
    private readonly undoStack: EditSnapshot[] = [];
    private readonly redoStack: EditSnapshot[] = [];
    /** One snapshot per in-flight tracked message (a confirm dialog may nest them). */
    private editSnapshots: EditSnapshot[] = [];
    /** The webview's current selection; the MCP copy commands act on exactly one node. */
    private selection: { nodeIds: string[]; edgeIds: string[] } = { nodeIds: [], edgeIds: [] };
    /** 150 ms throttle for the selection hand-off file (`ai-selection.json`). */
    private selectionTimer?: ReturnType<typeof setTimeout>;
    /** Signature of the last written selection, so a no-op reload does not rewrite files. */
    private lastSelectionSignature = '';
    /** `cfiwv.nodeSelected` context key, pushed only when it actually flips. */
    private nodeSelectedContext = false;
    private readonly disposables: vscode.Disposable[] = [];
    /** Watch the bound .cfiwv files so an agent write appears without closing the canvas. */
    private mapWatchers: vscode.FileSystemWatcher[] = [];
    private mapReloadTimer?: ReturnType<typeof setTimeout>;
    /** Root selected when this canvas was opened. It must not follow another editor silently. */
    private boundRoot?: string;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly output?: vscode.OutputChannel,
    ) {}

    get visible(): boolean {
        return this.panel?.visible === true;
    }

    /** Open (or reveal) the canvas beside the editor and render the current model. */
    show(options: { preserveFocus?: boolean } = {}): void {
        if (!this.boundRoot) {
            const resolution = this.resolveRoot();
            if (resolution.kind === 'ambiguous') {
                this.pickRoot(resolution.candidates.map((candidate) => candidate.root), options);
                return;
            }
            if (resolution.kind === 'none') {
                void vscode.window.showInformationMessage('CFIWV: 没有找到 .cfiwv/groups.yaml，请打开项目根目录或手动选择项目。');
                return;
            }
            this.boundRoot = resolution.root;
        }
        const root = this.workspaceRoot();
        if (!root) {
            void vscode.window.showWarningMessage('CFIWV: 当前项目根目录不可用，请重新选择项目。');
            return;
        }
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.Beside, options.preserveFocus === true);
            this.reload();
            return;
        }
        const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
        this.panel = vscode.window.createWebviewPanel(
            'cfiwvCanvas',
            'CFIWV 画布',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [media],
            },
        );
        this.watchBoundMap(root);
        this.panel.webview.html = this.html(this.panel.webview, media);
        this.panel.onDidDispose(() => {
            this.panel = undefined;
            this.boundRoot = undefined;
            this.webviewReady = false;
            this.pendingCards = [];
            this.chosenSource = undefined;
            this.cancelStepReplyWatch();
            this.clearMapWatchers();
            // A closed canvas has no selection: MCP must answer "not selected", not a stale node.
            this.selection = { nodeIds: [], edgeIds: [] };
            this.syncSelectionContext();
            this.flushSelectionWrite();
        }, null, this.disposables);
        this.panel.webview.onDidReceiveMessage((message: IncomingMessage) => {
            void this.onMessage(message).catch((err) => {
                const text = err instanceof Error ? err.message : String(err);
                this.output?.appendLine(`[canvas] message ${message.type} failed: ${text}`);
                void this.panel?.webview.postMessage({ type: 'workError', text, action: message.type, ...(message.type === 'acceptProposal' && {citationRequest:message.citationRequest}), ...(message.type === 'propose' && {replyId:message.replyId}) });
                // A refused include-boundary write must be visible, not a silent no-op.
                if (err instanceof MapWriteError) {
                    void vscode.window.showWarningMessage(`CFIWV: ${text}`);
                }
            });
        }, null, this.disposables);
        this.reload();
    }

    /** Attach what the caret points at: the called function if any, else the enclosing one. */
    async attachFromEditor(): Promise<void> {
        const root = this.workspaceRoot();
        const editor = vscode.window.activeTextEditor;
        if (!root || !editor) {
            this.log('[canvas] attach skipped: no workspace root or no active editor');
            void vscode.window.showInformationMessage('CFIWV: 把光标放进一个函数里再接入。');
            return;
        }
        if (!forDocument(editor.document)) return this.captureKnowledge();
        const caret = editor.selection.active;
        const here = `${this.relPath(root, editor.document.uri.fsPath)}:${caret.line + 1}`;
        const target = await this.resolveFromCursor(root, editor, caret);
        if (!target) {
            this.log(`[canvas] attach FAILED (no function) at ${here}`);
            void vscode.window.showInformationMessage(
                `CFIWV: 没能从 ${path.basename(editor.document.fileName)}:${caret.line + 1} 认出函数，请确认语言符号服务已就绪，或选中文本制成知识卡`,
            );
            return;
        }
        const already = loadMapDoc(root).doc.nodes.includes(target.focus.sym);
        this.attachFocus(target.focus);
        this.show({ preserveFocus: true });
        this.reload();
        const where = target.focus.file ? `${target.focus.file}:${target.focus.line ?? 0}` : '';
        this.log(
            `[canvas] attach ${already ? 'existing' : 'new'} ${target.focus.sym} via ${target.how} (from ${here})`,
        );
        void vscode.window.setStatusBarMessage(
            `CFIWV: ${already ? '已在画布里' : '已接入'} ${target.focus.label}${where ? `（${where}）` : ''}`,
            3000,
        );
    }

    /**
     * Decide what "this function" means at the caret: the definition under it when the caret sits
     * on a call/identifier (attaches the callee), otherwise the function whose body contains it.
     */
    private async resolveFromCursor(
        root: string,
        editor: vscode.TextEditor,
        caret: vscode.Position,
    ): Promise<{ focus: FocusInfo; how: 'definition' | 'enclosing' } | undefined> {
        const definition = await definitionAt(editor.document, caret);
        if (definition) {
            const rel = this.relPath(root, definition.file);
            if (!rel.startsWith('..')) {
                try {
                    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(definition.file));
                    const atDefinition = await this.resolveAt(document, definition.line, 0);
                    if (atDefinition) {
                        return { focus: atDefinition.focus, how: 'definition' };
                    }
                } catch (err) {
                    this.log(
                        `[canvas] definition ${definition.file}:${definition.line + 1} failed: ${
                            err instanceof Error ? err.message : String(err)
                        }`,
                    );
                }
            }
        }
        const enclosing = await this.resolveAt(editor.document, caret.line, caret.character);
        return enclosing ? { focus: enclosing.focus, how: 'enclosing' } : undefined;
    }

    /** Output channel + `.cfiwv/canvas-debug.log`, so attach problems are diagnosable. */
    private log(line: string): void {
        this.output?.appendLine(line);
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        try {
            fs.appendFileSync(
                path.join(root, '.cfiwv', 'canvas-debug.log'),
                `${new Date().toISOString()} ${line}\n`,
                'utf8',
            );
        } catch {
            /* logging must never break attaching */
        }
    }

    /** Attach one explicit function (CodeLens argument). */
    async attachAt(target: AttachTarget): Promise<void> {
        const root = this.workspaceRoot();
        if (!root || !target.file) {
            return;
        }
        const uri = vscode.Uri.file(target.file);
        const document = await vscode.workspace.openTextDocument(uri);
        const line = Math.max(0, Math.min(target.line ?? 0, Math.max(0, document.lineCount - 1)));
        const resolved = await this.resolveAt(document, line);
        if (!resolved) throw new Error('函数位置已变化或符号服务不可用，请刷新后重新接入');
        this.attachFocus(resolved.focus);
        this.show({ preserveFocus: true });
        this.reload();
    }

    /** Search the L0 canvas for phenomenon keywords and send the candidates to the webview. */
    searchPhenomenon(query: string): void {
        void this.onMessage({ type: 'explainSearch', query });
    }

    /** Re-read `.cfiwv/groups.yaml` + layout and repaint (also used after external edits). */
    reload(): void {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        try {
            // The canvas always shows the merged map: the main file plus every
            // included `maps/*.yaml` fragment. Writers still touch groups.yaml only
            // (see groups.ts), so fragment-owned content is never copied around.
            const loaded = loadMapDoc(root);
            this.doc = loaded.doc;
            // A YAML syntax error (main file or included fragment) is a real failure:
            // keep it for the sticky banner, together with include composition errors.
            this.loadError = this.doc.parseError
                ?? (loaded.errors.length > 0
                    ? loaded.errors
                          .slice(0, 3)
                          .map((issue) => `${issue.code}: ${issue.detail}`)
                          .join('\n')
                    : undefined);
            this.view = loadView(root);
            const layoutDoc = loadLayout(root);
            if (layoutDoc.schema !== LAYOUT_SCHEMA) {
                // Coordinates from the old grid layout would tear the new bands apart:
                // ignore them once, keep a backup, and say how to save the new layout.
                if (Object.keys(layoutDoc.positions).length > 0) {
                    try {
                        fs.copyFileSync(layoutPath(root), `${layoutPath(root)}.v1.bak`);
                    } catch {
                        // A read-only workspace must not break the canvas.
                    }
                    this.layoutNote =
                        '画布已改为分带布局：旧坐标已停用（备份为 layout.json.v1.bak），点「自动布局」或拖动后即保存新坐标';
                }
                this.positions = {};
            } else {
                this.positions = layoutDoc.positions;
            }
            // Drop coordinates that no longer belong to any node or group (renamed/deleted
            // symbols from older layouts would otherwise drag the bands apart).
            if (Object.keys(this.positions).length > 0) {
                const valid = new Set<string>([
                    ...this.doc.nodes,
                    ...this.doc.groups.map((group) => `group:${group.id}`),
                ]);
                const keep = (key: string): boolean => isArchLayoutKey(key) || valid.has(key);
                const stale = Object.keys(this.positions).filter((key) => !keep(key));
                if (stale.length > 0) {
                    this.positions = pruneLayout(root, keep).positions;
                }
            }
            // A position queued by pickFunction (or a drag still inside the 500 ms
            // debounce) is newer than the file: keep it until flushLayout writes it.
            for (const [key, point] of Object.entries(this.pendingLayout)) {
                this.positions[key] = point;
            }
        } catch (err) {
            this.loadError = (err as Error).message;
            this.output?.appendLine(`[canvas] cannot read canvas data: ${(err as Error).message}`);
            this.doc = EMPTY_DOC;
        }
        this.syncSelectionContext();
        this.scheduleSelectionWrite();
        this.post();
    }

    refresh(): void {
        this.reload();
    }

    dispose(): void {
        clearTimeout(this.layoutTimer);
        this.cancelStepReplyWatch();
        if (this.selectionTimer) {
            clearTimeout(this.selectionTimer);
            this.selectionTimer = undefined;
        }
        this.flushLayout();
        this.selection = { nodeIds: [], edgeIds: [] };
        this.syncSelectionContext();
        this.flushSelectionWrite();
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
        this.panel?.dispose();
        this.panel = undefined;
        this.clearMapWatchers();
    }

    // --- internals ---------------------------------------------------------

    /** Resolve an unbound canvas from the active editor and all workspace folders. */
    private resolveRoot() {
        const folders = (vscode.workspace.workspaceFolders ?? [])
            .map((folder) => folder.uri.fsPath);
        const active = vscode.window.activeTextEditor?.document?.uri?.fsPath;
        return resolveCfiwvRoot({ activePath: active, workspaceFolders: folders });
    }

    private pickRoot(roots: string[], options: { preserveFocus?: boolean } = {}): void {
        const unique = [...new Set(roots)];
        if (unique.length === 0 || typeof vscode.window.showQuickPick !== 'function') {
            void vscode.window.showErrorMessage('CFIWV: 找到多个项目，请用命令参数 --root 明确选择。');
            return;
        }
        const items = unique.map((root) => ({
            label: path.basename(root) || root,
            description: root,
            root,
        }));
        void vscode.window.showQuickPick(items, {
            title: '切换 CFIWV 项目图',
            placeHolder: '选择要切换的项目图（.cfiwv/groups.yaml）',
            matchOnDescription: true,
        }).then((item) => {
            if (!item) return;
            this.boundRoot = item.root;
            this.watchBoundMap(item.root);
            this.selection = { nodeIds: [], edgeIds: [] };
            this.output?.appendLine(`[canvas] selected root=${item.root}`);
            if (this.panel) this.reload();
            else this.show(options);
        });
    }

    /** Let the user change the project without closing the canvas. */
    selectRoot(): void {
        const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
        const candidates = findCfiwvRoots(folders).map((candidate) => candidate.root);
        this.pickRoot(candidates, { preserveFocus: true });
    }

    private workspaceRoot(): string | undefined {
        if (this.boundRoot) return isCfiwvRoot(this.boundRoot) ? this.boundRoot : undefined;
        const resolution = this.resolveRoot();
        return resolution.kind === 'explicit' || resolution.kind === 'nearest' || resolution.kind === 'single'
            ? resolution.root
            : undefined;
    }

    private clearMapWatchers(): void {
        if (this.mapReloadTimer) {
            clearTimeout(this.mapReloadTimer);
            this.mapReloadTimer = undefined;
        }
        for (const watcher of this.mapWatchers) watcher.dispose();
        this.mapWatchers = [];
    }

    private watchBoundMap(root: string): void {
        this.clearMapWatchers();
        if (typeof vscode.workspace.createFileSystemWatcher !== 'function') return;
        const patterns = [
            '.cfiwv/groups.yaml',
            '.cfiwv/groups.yml',
            '.cfiwv/maps/**/*.yaml',
            '.cfiwv/maps/**/*.yml',
            '.cfiwv/layout.json',
            '.cfiwv/view.json',
            '.cfiwv/views.yaml',
            '.cfiwv/views.yml',
            '.cfiwv/scenes.yaml',
            '.cfiwv/scenes.yml',
            '.cfiwv/architectures.yaml',
            '.cfiwv/architectures.yml',
        ];
        for (const pattern of patterns) {
            // Pass an absolute glob string instead of constructing RelativePattern directly.
            // This also keeps the host test stub and older VS Code runtimes compatible.
            const glob = path.join(root, pattern).replace(/\\/g, '/');
            const watcher = vscode.workspace.createFileSystemWatcher(glob);
            const changed = () => {
                if (this.mapReloadTimer) clearTimeout(this.mapReloadTimer);
                this.mapReloadTimer = setTimeout(() => {
                    this.mapReloadTimer = undefined;
                    if (!this.panel || this.boundRoot !== root) return;
                    this.output?.appendLine(`[canvas] external map change, reload root=${root}`);
                    this.reload();
                }, 250);
            };
            watcher.onDidChange(changed, undefined, this.disposables);
            watcher.onDidCreate(changed, undefined, this.disposables);
            watcher.onDidDelete(changed, undefined, this.disposables);
            this.mapWatchers.push(watcher);
        }
    }

    // --- selection hand-off to the MCP server (read-only file write) --------

    /** The selected node only counts when it still exists in the merged document. */
    private validSelectedNode(): string | undefined {
        if (this.selection.nodeIds.length !== 1) {
            return undefined;
        }
        const id = this.selection.nodeIds[0];
        if (typeof id !== 'string' || id.length === 0) {
            return undefined;
        }
        if (id.startsWith('group:')) {
            const groupId = id.slice('group:'.length);
            return this.doc.groups.some((group) => group.id === groupId) ? id : undefined;
        }
        return this.doc.nodes.includes(id) || this.doc.symbols[id] !== undefined ? id : undefined;
    }

    /** The selected edge id, only when it still resolves to an edge in the merged map. */
    private validSelectedEdge(): string | undefined {
        if (this.selection.edgeIds.length !== 1) {
            return undefined;
        }
        const id = this.selection.edgeIds[0];
        if (typeof id !== 'string' || id.length === 0) {
            return undefined;
        }
        const body = id.startsWith('edge:') ? id.slice('edge:'.length) : id;
        const at = body.indexOf('->');
        if (at <= 0) {
            return undefined;
        }
        const from = body.slice(0, at);
        const to = body.slice(at + 2);
        return this.doc.edges.some((edge) => edge.from === from && edge.to === to) ? id : undefined;
    }

    /** `cfiwv.nodeSelected`: exactly one existing node/edge is selected (command keybinding). */
    private syncSelectionContext(): void {
        const wanted = this.validSelectedNode() !== undefined || this.validSelectedEdge() !== undefined;
        if (wanted === this.nodeSelectedContext) {
            return;
        }
        this.nodeSelectedContext = wanted;
        try {
            const commands = vscode.commands as unknown as {
                executeCommand?: (id: string, ...args: unknown[]) => PromiseLike<unknown>;
            };
            if (typeof commands.executeCommand === 'function') {
                void Promise.resolve(commands.executeCommand('setContext', 'cfiwv.nodeSelected', wanted)).catch(
                    () => undefined,
                );
            }
        } catch {
            // Older hosts / the unit-test stub may not expose setContext; commands still work.
        }
    }

    /** Drop the selection (level change, drill-down, canvas close) and hand that off. */
    private clearCanvasSelection(): void {
        if (this.selection.nodeIds.length === 0 && this.selection.edgeIds.length === 0) {
            return;
        }
        this.selection = { nodeIds: [], edgeIds: [] };
        this.syncSelectionContext();
        this.scheduleSelectionWrite();
    }

    /** Coalesce a burst of selection events into one atomic file write (150 ms). */
    private scheduleSelectionWrite(): void {
        if (this.selectionTimer) {
            clearTimeout(this.selectionTimer);
        }
        this.selectionTimer = setTimeout(() => {
            this.selectionTimer = undefined;
            this.flushSelectionWrite();
        }, 150);
    }

    /** Write `<workspace>/.cfiwv/local/ai-selection.json` + `~/.cfiwv/ai-selection.json`. */
    private flushSelectionWrite(): void {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        const sym = this.validSelectedNode() ?? '';
        let mapHash = '';
        try {
            mapHash = computeMapHash(root);
        } catch {
            return;
        }
        const signature = `${sym}\u0000${this.level}\u0000${mapHash}`;
        if (signature === this.lastSelectionSignature) {
            return;
        }
        try {
            writeSelectionFiles(root, { sym, mapHash, level: this.level });
            this.lastSelectionSignature = signature;
        } catch (error) {
            // The canvas must keep working when ~/.cfiwv is read-only.
            this.output?.appendLine(`[canvas] cannot write the MCP selection file: ${(error as Error).message}`);
        }
    }

    /** Snippets are opt-in through `cfiwv.ai.contextLines` (0..40, default 0). */
    private snippetLines(): number {
        const raw = vscode.workspace.getConfiguration('cfiwv').get<number>('ai.contextLines', DEFAULT_SNIPPET_LINES);
        return typeof raw === 'number' && Number.isFinite(raw)
            ? Math.max(0, Math.min(MAX_SNIPPET_LINES, Math.trunc(raw)))
            : DEFAULT_SNIPPET_LINES;
    }

    private nodeContextFor(sym: string): NodeContextPayload | undefined {
        const root = this.workspaceRoot();
        if (!root || !sym) {
            return undefined;
        }
        return buildNodeContext({
            root,
            doc: this.doc,
            sym,
            level: this.level,
            snippetLines: this.snippetLines(),
        });
    }

    // Use the live webview selection, including projected edges and knowledge objects.
    cardFromSelection(): void {
        void this.panel?.webview.postMessage({ type: 'selectionCard' });
    }

    /**
     * `cfiwv.addNodeToDsh`: put a compact `/cfiwv:node:<id>` or `/cfiwv:edge:<id>` token
     * into the DSH composer. No file is opened, nothing is sent; the agent resolves the
     * token through the CFIWV MCP tools and the user types the requirement after it.
     */
    async addSelectedNodeToDsh(explicitSym?: string): Promise<void> {
        const candidate =
            typeof explicitSym === 'string' && explicitSym.trim().length > 0 ? explicitSym.trim() : this.validSelectedNode();
        const edgeId = candidate ? undefined : this.validSelectedEdge();
        let text: string;
        let name: string;
        if (candidate) {
            const payload = this.nodeContextFor(candidate);
            if (!payload) {
                void vscode.window.showInformationMessage('CFIWV: 这个节点不在当前地图上，请刷新画布后重新选择。');
                return;
            }
            name = payload.kind === 'group' ? payload.title : payload.label;
            const nodeId = payload.kind === 'group' ? payload.id : payload.sym;
            text = `/cfiwv:node:${nodeId}`;
        } else if (edgeId) {
            text = `/cfiwv:edge:${edgeId}`;
            name = edgeId;
        } else {
            void vscode.window.showInformationMessage('CFIWV: 先在画布上选中一个节点或一条边，再加入 DSH 输入框。');
            return;
        }
        await this.prefill(text, name);
    }

    private async prefill(text: string, name: string): Promise<'dsh' | 'clipboard' | 'failed'> {
        const commandApi = vscode.commands as unknown as {
            getCommands?: (filterInternal?: boolean) => PromiseLike<string[]>;
        };
        const commands = typeof commandApi.getCommands === 'function' ? await commandApi.getCommands(true) : [];
        if (commands.includes('dsh.prefillPrompt')) {
            try {
                const delivered = await vscode.commands.executeCommand('dsh.prefillPrompt', text);
                if (delivered === false) throw new Error('DSH 未能打开输入框');
                return 'dsh';
            } catch (error) {
                this.output?.appendLine(`[canvas] dsh.prefillPrompt failed: ${(error as Error).message}`);
            }
        }
        const dshInstalled =
            commands.includes('dsh.prefillPrompt') ||
            commands.includes('dsh.openSidebar') ||
            commands.includes('dsh.addSelectionContext') ||
            commands.includes('dsh.connect');
        try {
            await vscode.env.clipboard.writeText(text);
            let opened = false;
            if (commands.includes('dsh.openSidebar')) {
                try {
                    await vscode.commands.executeCommand('dsh.openSidebar');
                    opened = true;
                } catch (error) {
                    this.output?.appendLine(`[canvas] dsh.openSidebar failed: ${(error as Error).message}`);
                }
            }
            const message = opened
                ? `CFIWV: 已复制「${name}」并打开 DSH；在输入框粘贴后发送即可。`
                : dshInstalled
                  ? `CFIWV: 已复制「${name}」到剪贴板；打开 DSH 后粘贴发送即可。`
                  : `CFIWV: 未检测到 DSH 扩展，已复制「${name}」到剪贴板；粘贴后发送即可。`;
            void vscode.window.showInformationMessage(message);
            return 'clipboard';
        } catch {
            void vscode.window.showInformationMessage('CFIWV: 无法写入 DSH 输入框或剪贴板。');
            return 'failed';
        }
    }

    /**
     * A single-step proposal is handed off as a file under `.cfiwv/local/proposals/`.
     * The agent writes the JSON array there; polling the file avoids any manual paste.
     */
    private watchStepReply(root: string, replyId: string, instructions?: string): void {
        this.cancelStepReplyWatch();
        const file = path.join(root, stepReplyPath(replyId));
        const guide = instructions ? path.join(root, stepGuidePath(replyId)) : undefined;
        const dir = path.dirname(file);
        for (const folder of [path.join(root, '.cfiwv'), path.join(root, '.cfiwv', 'local'), dir]) {
            if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink())
                throw new Error('本地提案目录不能是符号链接');
        }
        fs.mkdirSync(dir, { recursive: true });
        if (fs.existsSync(file)) throw new Error('请求号已使用，请重新发起');
        if (guide && instructions) fs.writeFileSync(guide, instructions, { flag: 'wx', mode: 0o600 });
        const started = Date.now();
        let lastSignature = '';
        const timer = setInterval(() => {
            if (Date.now() - started > 15 * 60 * 1000) {
                this.finishStepReply(replyId);
                return;
            }
            let stat: fs.Stats;
            try {
                stat = fs.lstatSync(file);
            } catch {
                return;
            }
            if (!stat.isFile() || stat.size === 0) {
                return;
            }
            if (stat.size > 512 * 1024) {
                this.finishStepReply(replyId, undefined, '提案文件过大');
                return;
            }
            // Wait one poll for the size/mtime to settle so a half-written file is never read.
            const signature = `${stat.size}:${stat.mtimeMs}`;
            if (signature !== lastSignature) {
                lastSignature = signature;
                return;
            }
            let text: string;
            try {
                text = fs.readFileSync(file, 'utf8');
            } catch {
                return;
            }
            try {
                fs.rmSync(file, { force: true });
            } catch {
                // Transient local file: a failed cleanup must not lose the proposal.
            }
            this.finishStepReply(replyId, text);
        }, 250);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.stepReplyWatch = { replyId, timer, guide };
    }

    private finishStepReply(replyId: string, text?: string, error?: string): void {
        if (this.stepReplyWatch?.replyId === replyId) {
            this.cancelStepReplyWatch();
        }
        void this.panel?.webview.postMessage({
            type: 'stepReply',
            replyId,
            ...(error ? { error } : text ? { text } : { expired: true }),
        });
    }

    private cancelStepReplyWatch(): void {
        if (!this.stepReplyWatch) {
            return;
        }
        clearInterval(this.stepReplyWatch.timer);
        if (this.stepReplyWatch.guide) {
            try { fs.unlinkSync(this.stepReplyWatch.guide); }
            catch (err) { this.log('[canvas] 临时提案说明清理失败 ' + String(err)); }
        }
        this.stepReplyWatch = undefined;
    }

    private webviewReady = false;
    private sourceQuery = 0;
    private chosenSource?: {root:string; file:string};
    private pendingCards: { title: string; reasoning: string; source: string; kind?: string }[] = [];

    captureKnowledge(): void | Promise<void> {
        const editor = vscode.window.activeTextEditor;
        const root = this.workspaceRoot();
        if (!root || !editor) throw new Error('请先打开项目和文档');
        const { document, selection } = editor;
        const file = this.relPath(root, document.uri.fsPath);
        if (document.uri.scheme !== 'file' || path.isAbsolute(file) || file.startsWith('../') || file === '..') {
            throw new Error('请先将文档保存在当前项目内');
        }
        const stage = ({ text, start, end, title, kind }: Awaited<ReturnType<typeof objectAt>>) => {
            const reasoning = text.replace(/\r\n/g, '\n').trim();
            if (!reasoning || reasoning.length > 8000) throw new Error('请选中 1 到 8000 个字符');
            const source = file + ':' + start + '-' + end;
            this.pendingCards.push({ title: title?.trim() || reasoning.split('\n')[0].slice(0,60), reasoning, source,
                ...(kind ? {kind} : {}) });
            this.show();
            this.deliverCards();
        };
        if (selection.isEmpty) return objectAt(document,selection.active.line).then(stage);
        stage({ text: document.getText(selection), start:selection.start.line+1,
            end:selection.end.line + (selection.end.character ? 1 : 0), title:undefined, kind:undefined });
    }

    private deliverCards(): void {
        if (!this.webviewReady || !this.panel || !this.pendingCards.length) return;
        void this.panel.webview.postMessage({ type: 'knowledgeSelection', cards: this.pendingCards.splice(0) });
    }

    private relPath(root: string, file: string): string {
        return path.relative(root, file).replace(/\\/g, '/');
    }

    private async resolveAt(
        document: vscode.TextDocument,
        line: number,
        column?: number,
    ): Promise<{ focus: FocusInfo } | undefined> {
        const root = this.workspaceRoot();
        if (!root) {
            return undefined;
        }
        const rel = this.relPath(root, document.uri.fsPath);
        if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return;
        const support = forDocument(document);
        if (!support) {
            this.log(`[canvas] attach FAILED ${rel}:${line + 1} :: no language adapter for this file`);
            return undefined;
        }
        const resolved = await support.resolveAt(document, rel, line, column);
        if ('reason' in resolved) {
            const text = document.lineAt(Math.min(line, Math.max(0, document.lineCount - 1))).text;
            this.log(`[canvas] attach FAILED ${rel}:${line + 1} :: ${resolved.reason} :: ${text.trim().slice(0, 120)}`);
            return undefined;
        }
        const { focus } = resolved;
        const id = parseTrailSym(focus.sym);
        if (focus.file !== rel || id.file !== rel || id.kind !== focus.kind ||
            !Number.isInteger(focus.line) || focus.line < 1 || focus.line > document.lineCount)
            throw new Error('语言适配器返回了不属于当前文件的符号或无效行号');
        this.log(`[canvas] resolved ${resolved.focus.sym} (via ${resolved.source})`);
        return { focus: resolved.focus };
    }

    private attachFocus(focus: FocusInfo): void {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        addNode(root, focus.sym);
        updateAnnotation(root, focus.sym, {
            label: focus.label,
            className: focus.className ?? null,
            file: focus.file ?? null,
            line: focus.line ?? null,
            kind: focus.kind,
        });
    }

    private model(): CanvasModel {
        const model = this.buildModelAt(this.level, this.parentGroupId, { fold: true });
        // The L2 partition view is a saved preference (in .cfiwv/local/view.json), not webview
        // state: reopening the canvas or VS Code must show the same picture. A level without an
        // entry keeps the compact default (see compactViewFor).
        model.viewCompact = compactViewFor(this.view, this.level);
        return model;
    }

    /**
     * The single model-construction path. `fold:false` is what `explain` uses: it must see
     * every attached symbol at L0, not the drilled subset currently on screen.
     */
    private buildModelAt(
        level: CanvasLevel,
        parentGroupId: string | undefined,
        options: { fold: boolean },
    ): CanvasModel {
        const model = buildCanvasModel({
            groups: this.doc.groups,
            nodes: this.doc.nodes,
            edges: this.doc.edges,
            symbols: this.doc.symbols,
            layout: this.positions,
            level,
            parentGroupId,
            bands: this.doc.bands,
        });
        // Scenes are authored against L0 symbols. Everything below always uses the L0
        // model: validating or lifting against a drilled level would report every scene
        // as "unknown symbol" — the authoring is fine, the level is simply not playable.
        const sceneModel = level === 0 && !parentGroupId
            ? model
            : buildCanvasModel({
                  groups: this.doc.groups,
                  nodes: this.doc.nodes,
                  edges: this.doc.edges,
                  symbols: this.doc.symbols,
                  layout: this.positions,
                  level: 0,
                  parentGroupId: undefined,
                  bands: this.doc.bands,
              });
        model.liftIndex = buildLiftIndex(sceneModel);
        if (this.doc.summary) {
            // The one-sentence answer authored in groups.yaml; shown in the header.
            model.summary = this.doc.summary;
        }
        model.history = { undo: this.undoStack.length > 0, redo: this.redoStack.length > 0 };
        const windowRoot = this.workspaceRoot();
        if (windowRoot) {
            const rect = this.readViewWindow(windowRoot);
            if (rect) {
                model.viewWindow = rect;
            }
        }
        const root = this.workspaceRoot();
        if (root) {
            try {
                // v2 files (frames + steps) have their own authoring contract; v1 files
                // (flat beats) keep loading exactly as before.
                const loadedV2 = loadScenes2(root);
                if (isScenesV2(loadedV2.doc)) {
                    const globalIntervalMs = this.playbackSettings().intervalSec * 1000;
                    const validated = validateScenes2(sceneModel, loadedV2.doc, { defaultIntervalMs: globalIntervalMs });
                    model.scenes = {
                        schema: SCENES_SCHEMA_V2,
                        scenes: validated.scenes,
                        issues: validated.issues,
                        error: loadedV2.error ? loadedV2.error.detail : undefined,
                    };
                    this.playScenes = validated.scenes;
                } else {
                    const loadedScenes = loadScenes(root);
                    const validated = validateScenes(sceneModel, loadedScenes.doc);
                    model.scenes = {
                        schema: SCENES_SCHEMA,
                        scenes: validated.scenes,
                        issues: validated.issues,
                    };
                    if (loadedScenes.error) {
                        model.scenes.error = loadedScenes.error.detail;
                    }
                    this.playScenes = validated.scenes.map((scene) => fromV1(scene, this.playbackSettings().intervalSec * 1000));
                }
            } catch (err) {
                // A broken scenes file must never take the canvas down with it.
                model.scenes = {
                    scenes: [],
                    issues: [],
                    error: `scenes 校验失败：${err instanceof Error ? err.message : String(err)}`,
                };
                this.playScenes = [];
            }
        }
        if (root) {
            try {
                const loadedArchitectures = loadArchitectures(root);
                if (loadedArchitectures.error) model.architecturesError = loadedArchitectures.error.detail;
                else if (loadedArchitectures.doc !== undefined) {
                    const architectureReport = validateArchitectures(loadedArchitectures.doc);
                    if (architectureReport.doc) {
                        model.architectures = architectureReport.doc.scopes;
                        model.architectureObjects = architectureReport.doc.objects;
                        model.architectureMemberships = architectureReport.doc.memberships;
                        model.architectureRelations = architectureReport.doc.relations;
                    }
                    const architectureProblems = architectureReport.issues.filter(item => item.severity === 'error');
                    if (architectureProblems.length > 0) model.architecturesError = architectureProblems.map(item => item.detail).join('；');
                }
                const loadedViews = loadViews(root);
                if (loadedViews.error) {
                    model.viewsError = loadedViews.error.detail;
                } else if (loadedViews.doc !== undefined) {
                    const rawViews = ((loadedViews.doc as { views?: Array<{ level?: unknown }> }).views || []);
                    const wanted = new Set(rawViews.map((item) => item.level));
                    const levelModels: Partial<Record<0 | 1 | 2, ReturnType<typeof buildCanvasModel>>> = { 0: sceneModel };
                    for (const lv of [1, 2] as const) {
                        if (!wanted.has(lv)) continue;
                        levelModels[lv] = buildCanvasModel({
                            groups: this.doc.groups,
                            nodes: this.doc.nodes,
                            edges: this.doc.edges,
                            symbols: this.doc.symbols,
                            layout: this.positions,
                            level: lv,
                            parentGroupId: undefined,
                            bands: this.doc.bands,
                        });
                    }
                    const report = validateViews(levelModels, loadedViews.doc, { scopes: model.architectures?.map(item => item.id) });
                    this.views = report.views;
                    model.views = report.views;
                    model.viewsIssues = [
                        ...(loadedViews.issues ?? []),
                        ...report.issues,
                        ...checkSceneViews(this.playScenes, report.views),
                    ];
                }
            } catch (err) {
                model.viewsError = `views 校验失败：${err instanceof Error ? err.message : String(err)}`;
            }
        }
        if (!options.fold) {
            return model;
        }
        // Band ids include the L2 layer partitions (`layer:*`), the authored L2 bands
        // (empty ones too, otherwise an unchecked empty band rebounds) and every node band.
        // The webview sends the allow-list; the host turns it back into hidden ids here.
        const bandIds = bandIdsOf(model);
        const hidden = hiddenBandsFor(this.view, model.level, bandIds);
        if (hidden.length > 0) {
            model.hiddenBands = hidden;
        }
        const foldedModules = foldedModulesFor(this.view, model.level);
        if (foldedModules.length > 0) {
            model.foldedModules = foldedModules;
        }
        return model;
    }

    /** Direct children of a drilled group: functions for a block, `group:<id>` below it. */
    private childSymsOf(groupId: string | undefined): string[] {
        if (!groupId) {
            return [];
        }
        const group = this.doc.groups.find((entry) => entry.id === groupId);
        if (!group) {
            return [];
        }
        if (group.level === 1) {
            return symbolsOf(this.doc.groups, group.id);
        }
        const out: string[] = [];
        for (const member of group.members) {
            if (!isGroupRef(member)) {
                continue;
            }
            const id = groupRefId(member);
            if (this.doc.groups.some((entry) => entry.id === id)) {
                out.push(`group:${id}`);
            }
        }
        return out;
    }

    private playbackSettings(): { intervalSec: number; singleStep: boolean } {
        const config = vscode.workspace.getConfiguration('cfiwv');
        const rawInterval = config.get<number>('playback.intervalSec', 3);
        const intervalSec = Number.isFinite(rawInterval) ? Math.min(60, Math.max(1, Math.round(rawInterval))) : 3;
        return { intervalSec, singleStep: config.get<boolean>('playback.singleStep', false) === true };
    }

    private post(): void {
        if (!this.panel) {
            return;
        }
        const model = this.model();
        model.playback = this.playbackSettings();
        // A broken groups.yaml must not look like "you attached nothing": the model carries
        // the parse failure so the webview shows a sticky banner and hides the empty hint.
        if (this.loadError) {
            model.loadError = this.loadError;
        }
        Object.assign(model, { mapRoot: this.workspaceRoot(), workbench: workbenchModel(this.doc) });
        void this.panel.webview.postMessage({ type: 'canvas', model });
        const rootText = this.boundRoot || '未绑定';
        const statusText = this.loadError
            ? `画布数据读取失败：${this.loadError}（修复 .cfiwv/groups.yaml 后刷新画布）`
            : `图根 ${rootText} · ${model.stats.nodes} 个节点 · ${model.stats.edges} 条边${
                  model.stats.ungrouped > 0 ? ` · ${model.stats.ungrouped} 条边跨出可见范围` : ''
              }${this.layoutNote ? ` · ${this.layoutNote}` : ''}`;
        void this.panel.webview.postMessage({ type: 'status', text: statusText });
        // Tell the webview which nodes the current drill-down contains, so entering a
        // group shows its contents instead of an empty selection.
        const focus = this.focusGroupId;
        this.focusGroupId = undefined;
        // Drilling into a component lands on the L1 view, whose node is `group:<id>` — not its
        // functions (that would highlight nothing and dim the whole board).
        void this.panel.webview.postMessage({
            type: 'highlight',
            syms: focus ? [`group:${focus}`] : this.childSymsOf(this.parentGroupId),
        });
    }

    private async onMessage(message: IncomingMessage): Promise<void> {
        if (message.type === 'error') {
            // A webview render crash is the one failure the user cannot see in the canvas
            // itself, so it has to reach the log the crash card points at — even when there
            // is no workspace root, which every other message needs.
            const text = typeof message.message === 'string' && message.message.length > 0
                ? message.message
                : 'unknown webview error';
            this.log(`[canvas] webview error: ${text}`);
            return;
        }
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        const tracked = EDIT_MESSAGES.has(message.type);
        if (tracked) {
            this.beginEdit();
        }
        try {
        switch (message.type) {
            case 'draftScene': {
                const file = path.join(root,'.cfiwv','scenes.yaml');
                if (vscode.workspace.textDocuments?.some(d => d.isDirty && d.uri.fsPath === file)) {
                    throw new Error('请先保存编辑器中的 scenes.yaml，再试播或保存方案');
                }
                const result = prepareScene(root,message.draft,message.revision);
                if (message.revision !== undefined) {
                    this.reload();
                    void this.panel?.webview.postMessage({type:'sceneSaved',id:result.scene.id});
                } else {
                    void this.panel?.webview.postMessage({type:'scenePreview',...result});
                }
                return;
            }
            case 'searchSources': {
                const {query, requestId} = message;
                if (typeof query !== 'string' || query.length > 256 || typeof requestId !== 'string') return;
                try {
                    const generation = ++this.sourceQuery;
                    const stale = () => generation !== this.sourceQuery || this.workspaceRoot() !== root;
                    if (message.reset) this.chosenSource = undefined;
                    if (message.choose) {
                        const picked = await vscode.window.showOpenDialog({
                            defaultUri:vscode.Uri.file(root), canSelectMany:false, canSelectFolders:false,
                            openLabel:'在这份项目资料中搜索',
                        });
                        if (stale()) return;
                        if (picked?.[0]) {
                            const file = this.relPath(root, picked[0].fsPath);
                            projectFile(root,file,/\.pdf$/i.test(file) ? Infinity : undefined);
                            this.chosenSource = {root,file};
                        }
                    }
                    const chosen = this.chosenSource?.root === root ? this.chosenSource.file : undefined;
                    const documents = [...(vscode.workspace.textDocuments ?? []),
                        ...(vscode.window.visibleTextEditors ?? []).map(e => e.document)];
                    const opened = documents.filter(d => d.uri.scheme === 'file' && !d.isClosed)
                        .map(d => this.relPath(root,d.uri.fsPath))
                        .filter(file => !file.startsWith('../') && !path.isAbsolute(file) && !file.startsWith('.cfiwv/'));
                    const linked = Object.values(this.doc.symbols).filter(s => s.evidenceKind).map(s => s.file);
                    const sources = workbenchModel(this.doc).concepts.map(c => sourceLocation(c.source)?.file);
                    const files = [...opened,...linked,...sources].filter((file): file is string => !!file);
                    const result = await searchSources(root,files,query,chosen,stale);
                    if (stale()) return;
                    // A visible editor selection is already an explicit passage.
                    // Offer it before typing a query. Saving still checks the file on disk.
                    if (!query) for (const {document,selection} of vscode.window.visibleTextEditors ?? []) {
                        if (!selection || selection.isEmpty || document.isDirty || document.uri.scheme !== 'file') continue;
                        const file = this.relPath(root,document.uri.fsPath);
                        if (!opened.includes(file) || (chosen && file !== chosen)) continue;
                        try { projectFile(root,file); } catch { continue; }
                        const raw = document.getText(selection).replace(/\r\n/g,'\n');
                        const text = raw.trim();
                        if (!text || text.length > 8000) continue;
                        const end = selection.end.line + (selection.end.character ? 1 : 0);
                        result.hits.push({file,source:file+':'+(selection.start.line+1)+'-'+end,text,
                            revision:textRevision(document.getText()),heading:'编辑器选区',score:100,
                            offset:(selection.start.character ?? 0) + raw.indexOf(text)});
                    }
                    const dirty = new Set(documents.filter(d => d.isDirty).map(d => this.relPath(root,d.uri.fsPath)));
                    if (dirty.size && (chosen ? dirty.has(chosen) : files.some(file => dirty.has(file)))) {
                        result.hits = result.hits.filter(h => !dirty.has(h.file));
                        result.notices.unshift('已跳过有未保存修改的文本，保存后可重新搜索');
                    }
                    if (query && chosen && /\.pdf$/i.test(chosen) && !result.hits.some(h => h.file === chosen))
                        result.notices.unshift('PDF 没有命中。首次使用请先运行 cfiwv document index --file "' + chosen + '" --write');
                    void this.panel?.webview.postMessage({type:'sourceResults',requestId,chosen,...result});
                } catch (err) {
                    void this.panel?.webview.postMessage({type:'sourceResults',requestId,hits:[],notices:[(err as Error).message]});
                }
                return;
            }
            case 'acceptProposal': {
                if (message.citationRequest && message.mapRoot !== root) throw new Error('项目已切换，请重新选择来源');
                if (this.loadError || message.revision !== revisionOf(this.doc)) throw new Error('请刷新并检查地图版本');
                if (Array.isArray(message.actions)) for (const action of message.actions) {
                    const file = action?.citation && typeof action.source === 'string' && sourceLocation(action.source)?.file;
                    if (file && vscode.workspace.textDocuments?.some(d => d.isDirty && this.relPath(root,d.uri.fsPath) === file))
                        throw new Error('来源有未保存的修改，请保存后核对');
                }
                acceptProposal(root, message.revision, message.actions, message.scope);
                this.reload();
                if (message.citationRequest) {
                    void this.panel?.webview.postMessage({type:'citationSaved', requestId:message.citationRequest});
                    return;
                }
                const pathOnly = Array.isArray(message.actions) && message.actions.every(action => action.op === 'review');
                void this.panel?.webview.postMessage({ type: 'proposalSaved', pathOnly, scoped: !!message.scope });
                return;
            }
            case 'cancelStep':
                if (this.stepReplyWatch?.replyId === message.replyId) this.cancelStepReplyWatch();
                return;
            case 'propose': {
                if (typeof message.prompt !== 'string' || message.prompt.length > 24000) throw new Error('请缩短提案内容');
                const replyId = message.replyId;
                if (replyId !== undefined && !isStepReplyId(replyId)) throw new Error('提案请求号无效');
                if (message.guide !== undefined && (typeof message.guide !== 'string' || message.guide.length > 24000))
                    throw new Error('提案说明无效');
                // DSH may return a file before its command promise settles.
                if (replyId) this.watchStepReply(root, replyId, message.guide);
                const delivery = await this.prefill(message.prompt, '当前选区');
                if (replyId && this.stepReplyWatch?.replyId !== replyId) return;
                if (delivery === 'failed') {
                    this.cancelStepReplyWatch();
                    throw new Error('无法写入 DSH 输入框或剪贴板');
                }
                void this.panel?.webview.postMessage({ type: 'stepQueued', replyId: replyId ?? '', delivery });
                return;
            }
            case 'cardSource': {
                const card = workbenchModel(this.doc).concepts.find(c => c.id === message.id);
                const loc = sourceLocation(card?.source);
                if (card?.citation && loc?.page) {
                    verifyCitation(root,card);
                    const uri = vscode.Uri.file(projectFile(root,loc.file,Infinity)).with({fragment:'page=' + loc.page});
                    await vscode.commands.executeCommand('vscode.open', uri, {viewColumn:vscode.ViewColumn.Beside,preview:true});
                    return;
                }
                const {abs,line,end} = cardLocation(root,this.doc,message.id);
                const document = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
                if (end > document.lineCount) throw new Error('来源行号已越界，请重新核对资料');
                if (card?.citation && document.isDirty) throw new Error('来源有未保存的修改，请保存后核对');
                const range = new vscode.Range(line-1,0,end-1,document.lineAt(end-1).text.length);
                const quote = card?.citation && card.reasoning;
                const excerpt = quote && document.getText(range).replace(/\r\n/g,'\n');
                const offset = card?.citation?.offset ?? (excerpt && quote ? excerpt.indexOf(quote) : -1);
                const point = (count:number) => {
                    const parts = (excerpt || '').slice(0,count).split('\n');
                    return new vscode.Position(line + parts.length - 2,parts.at(-1)!.length);
                };
                await vscode.window.showTextDocument(document, {
                    viewColumn: this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One,
                    preview:true, preserveFocus:true,
                    selection:quote && offset >= 0 ? new vscode.Range(point(offset),point(offset+quote.length)) : range,
                });
                return;
            }
            case 'walkEvidence': {
                const { abs, ...info } = inspectWalk(root, this.doc, message.id);
                void this.panel?.webview.postMessage({ type: 'walkResult', id: message.id, info });
                if (message.step !== undefined) {
                    const step = info.steps[message.step];
                    if (!step) return;
                    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
                    await vscode.window.showTextDocument(document, {
                        viewColumn: this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One,
                        preview: true, preserveFocus: true,
                        selection: new vscode.Range(new vscode.Position(step.line - 1, 0), new vscode.Position(step.end, 0)),
                    });
                }
                return;
            }
            case 'stub': {
                if (vscode.workspace.isTrusted === false) throw new Error('请在受信任的工作区创建骨架');
                const content = moduleStub(root, message.module, message.file, message.revision, message.preview);
                void this.panel?.webview.postMessage({ type: 'stubResult', content, file: message.file, created: message.preview !== undefined });
                return;
            }
            case 'ready':
                this.reload();
                this.webviewReady = true;
                this.deliverCards();
                return;
            case 'openLocation':
                await this.openLocation(message.sym);
                return;
            case 'reconnect': {
                if (message.from && message.to && message.oldFrom && message.oldTo) {
                    removeEdge(root, message.oldFrom, message.oldTo);
                    const edge: StoredEdge = { from: message.from, to: message.to, kind: 'manual' };
                    if (message.fromHandle) {
                        edge.fromHandle = message.fromHandle;
                    }
                    if (message.toHandle) {
                        edge.toHandle = message.toHandle;
                    }
                    addEdge(root, edge);
                    this.reload();
                }
                return;
            }
            case 'connect': {
                if (message.from && message.to) {
                    const edge: StoredEdge = { from: message.from, to: message.to, kind: 'manual' };
                    if (message.fromHandle) {
                        edge.fromHandle = message.fromHandle;
                    }
                    if (message.toHandle) {
                        edge.toHandle = message.toHandle;
                    }
                    addEdge(root, edge);
                    this.log(`[canvas] connect ${message.from} -> ${message.to}`);
                    this.reload();
                }
                return;
            }
            case 'addNodeId': {
                const id = await this.addNodeId();
                if (!id) return;
                addNode(root, id);
                if (message.at && typeof message.at.x === 'number' && typeof message.at.y === 'number') {
                    this.queueLayout({ [id]: { x: Math.round(message.at.x), y: Math.round(message.at.y) } });
                }
                this.reload();
                return;
            }
            case 'pickFunction': {
                const focus = await this.pickFunction();
                if (!focus) {
                    return;
                }
                this.attachFocus(focus);
                if (message.at && typeof message.at.x === 'number' && typeof message.at.y === 'number') {
                    this.queueLayout({
                        [focus.sym]: { x: Math.round(message.at.x), y: Math.round(message.at.y) },
                    });
                }
                if (message.from && message.from !== focus.sym) {
                    const edge: StoredEdge = { from: message.from, to: focus.sym, kind: 'manual' };
                    if (message.fromHandle) {
                        edge.fromHandle = message.fromHandle;
                    }
                    addEdge(root, edge);
                }
                this.reload();
                return;
            }
            case 'createGroup': {
                const members = (message.members ?? []).filter((member) => typeof member === 'string' && member.length > 0);
                if (members.length === 0) {
                    return;
                }
                const result = createGroupInMap(root, this.doc.groups, {
                    members,
                    title: message.title ?? undefined,
                    color: message.color ?? undefined,
                    labels: this.labelMap(),
                });
                if (!result.group) {
                    void vscode.window.showWarningMessage(`CFIWV: 不能把这几个节点合成一个块（${result.reason ?? '未知原因'}）。`);
                    return;
                }
                saveGroups(root, result.groups, { sources: this.doc.mapSources });
                this.reload();
                void vscode.window.setStatusBarMessage(
                    `CFIWV: 新建 ${result.group.level === 1 ? '构件' : result.group.level === 2 ? '模块' : '整体'}「${result.group.title}」`,
                    2500,
                );
                return;
            }
            case 'deleteSelection': {
                const nodeList = (message.nodes ?? []).filter((sym) => typeof sym === 'string' && sym.length > 0);
                const edgeList = (message.edges ?? []).filter((id) => typeof id === 'string' && id.length > 0);
                if (nodeList.length + edgeList.length === 0) {
                    return;
                }
                if (nodeList.length + edgeList.length >= 3) {
                    const answer = await vscode.window.showWarningMessage(
                        `CFIWV: 删除 ${nodeList.length} 个节点、${edgeList.length} 条边？`,
                        { modal: true },
                        '删除',
                    );
                    if (answer !== '删除') {
                        return;
                    }
                }
                for (const sym of nodeList) {
                    if (sym.startsWith('group:')) {
                        const deletion = deleteGroupInMap(root, loadMapDoc(root).doc.groups, sym.slice('group:'.length));
                        if (deletion.reason) {
                            void vscode.window.showWarningMessage(`CFIWV: ${deletion.reason}`);
                            continue;
                        }
                        saveGroups(root, deletion.groups, { sources: this.doc.mapSources });
                        for (const edge of this.doc.edges) {
                            if (edge.from === sym || edge.to === sym) removeEdge(root, edge.from, edge.to);
                        }
                        continue;
                    }
                    removeNode(root, sym);
                }
                for (const id of edgeList) {
                    const parsed = this.edgeEnds(id);
                    if (parsed) {
                        removeEdge(root, parsed.from, parsed.to);
                    }
                }
                this.reload();
                return;
            }
            case 'updateAnnotation': {
                if (message.sym && message.patch) {
                    updateAnnotation(root, message.sym, message.patch);
                    this.reload();
                }
                return;
            }
            case 'updateEdge': {
                if (message.from && message.to && message.patch) {
                    updateEdge(root, message.from, message.to, message.patch);
                    this.reload();
                }
                return;
            }
            case 'moveNode': {
                if (message.sym) {
                    moveNodeToGroup(root, message.sym, message.groupId ?? null);
                    this.reload();
                }
                return;
            }
            case 'updateGroup': {
                if (message.id && message.patch) {
                    const edited = updateGroupInMap(root, this.doc.groups, message.id, message.patch);
                    if (edited.reason) {
                        void vscode.window.showWarningMessage(`CFIWV: ${edited.reason}`);
                        return;
                    }
                    saveGroups(root, edited.groups, { sources: this.doc.mapSources });
                    this.reload();
                }
                return;
            }
            case 'explain': {
                const anchor = message.anchor;
                if (!anchor) {
                    return;
                }
                const l0 = this.buildModelAt(0, undefined, { fold: false });
                let evidence;
                const staticFile = path.join(root, '.cfiwv', 'static', 'callgraph.json');
                if (fs.existsSync(staticFile)) {
                    const loaded = loadStaticGraph(staticFile);
                    if (loaded.ok) {
                        const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
                        evidence = normalizeStaticEvidence(loaded.doc, l0, { head });
                    }
                }
                const result = explain({ model: l0, anchor, evidence });
                this.lastExplain = result;
                void this.panel?.webview.postMessage({ type: 'explainResult', result });
                this.postExplainStep(result, 0);
                return;
            }
            case 'explainSearch': {
                const l0 = this.buildModelAt(0, undefined, { fold: false });
                const query = message.query || '';
                const candidates = searchAnchors(l0, query);
                void this.panel?.webview.postMessage({ type: 'explainCandidates', query, candidates });
                return;
            }
            case 'explainStep': {
                if (!this.lastExplain || !message.id) {
                    return;
                }
                const index = this.lastExplain.steps.findIndex((step) => step.id === message.id);
                if (index >= 0) {
                    this.postExplainStep(this.lastExplain, index);
                }
                return;
            }
            case 'setVisibleBands': {
                if (typeof message.compact === 'boolean') {
                    this.view.compact ??= {};
                    this.view.compact[String(this.level)] = message.compact;
                }
                const visible = (message.visible ?? []).filter((id): id is string => typeof id === 'string');
                if (visible.length > 0) {
                    this.view.visible[String(this.level)] = visible;
                } else {
                    delete this.view.visible[String(this.level)];
                }
                const folded = (message.folded ?? []).filter((id): id is string => typeof id === 'string');
                if (folded.length > 0) {
                    this.view.folded = this.view.folded ?? {};
                    this.view.folded[String(this.level)] = folded;
                } else if (this.view.folded) {
                    delete this.view.folded[String(this.level)];
                }
                try {
                    saveView(root, this.view);
                } catch (err) {
                    this.output?.appendLine(`[canvas] cannot save the view state: ${(err as Error).message}`);
                }
                this.post();
                return;
            }
            case 'setCompactView': {
                // One entry per level: explicit true is stored too, so the file says what the
                // user saw instead of relying on the default forever.
                this.view.compact = this.view.compact ?? {};
                this.view.compact[String(this.level)] = message.compact !== false;
                try {
                    saveView(root, this.view);
                } catch (err) {
                    this.output?.appendLine(`[canvas] cannot save the view state: ${(err as Error).message}`);
                }
                this.post();
                return;
            }
            case 'saveViewWindow': {
                this.saveViewWindow(message.rect);
                return;
            }
            case 'createFrameView': {
                const created = this.createFrameView(message.sceneId, message.stepIndex, message.kind);
                void this.panel?.webview.postMessage({ type: 'viewText', ...created });
                this.post();
                return;
            }
            case 'renderView': {
                const view = this.projectStepView(message.sceneId, message.stepIndex, message.kind, message.viewId);
                void this.panel?.webview.postMessage({ type: 'viewText', ...view });
                return;
            }
            case 'saveImage': {
                await this.saveImage(message.dataUrl, message.name);
                return;
            }
            case 'saveDrawio': {
                await this.saveDrawio(message.name);
                return;
            }
            case 'selectionChanged': {
                this.selection = {
                    nodeIds: (message.nodeIds ?? [])
                        .filter((id): id is string => typeof id === 'string' && id.length > 0)
                        .slice(0, 200),
                    edgeIds: (message.edgeIds ?? [])
                        .filter((id): id is string => typeof id === 'string' && id.length > 0)
                        .slice(0, 200),
                };
                this.syncSelectionContext();
                this.scheduleSelectionWrite();
                return;
            }
            case 'refresh':
                this.refresh();
                return;
            case 'undo': {
                await this.undoEdit();
                return;
            }
            case 'redo': {
                await this.redoEdit();
                return;
            }
            case 'saveLayout': {
                this.queueLayout(message.positions ?? {});
                return;
            }
            case 'enterGroup': {
                this.clearCanvasSelection();
                this.focusGroupId = message.childId;
                this.enterGroup(message.id);
                return;
            }
            case 'leaveGroup': {
                this.clearCanvasSelection();
                const previous = this.stack.pop();
                // A scene can restore a drilled view via setLevel without restoring its stack.
                this.level = previous?.level ?? (this.parentGroupId ? this.level + 1 : 0);
                this.parentGroupId = previous?.parentGroupId;
                this.post();
                return;
            }
            case 'gotoGroup': {
                this.clearCanvasSelection();
                this.stack.length = 0;
                if (message.groupId) {
                    this.enterGroup(message.groupId);
                } else {
                    this.level = 0;
                    this.parentGroupId = undefined;
                    this.post();
                }
                return;
            }
            case 'setLevel': {
                this.clearCanvasSelection();
                const level = Math.min(Math.max(2, ...this.doc.groups.map(g => g.level)), Math.max(0, Math.round(message.level ?? 0))) as CanvasLevel;
                this.level = level;
                this.parentGroupId = this.doc.groups.find(g => g.id === message.parentGroupId && g.level === level + 1)?.id;
                this.stack.length = 0;
                this.post();
                return;
            }
            default:
                return;
        }
        } finally {
            if (tracked) {
                this.endEdit();
            }
        }
    }

    private snapshotNow(): EditSnapshot {
        return { doc: JSON.parse(JSON.stringify(this.doc)) as CanvasDoc, positions: { ...this.positions } };
    }

    private beginEdit(): void {
        this.editSnapshots.push(this.snapshotNow());
    }

    private endEdit(): void {
        const before = this.editSnapshots.pop();
        if (!before) {
            return;
        }
        const after = this.snapshotNow();
        if (
            JSON.stringify(before.doc) === JSON.stringify(after.doc) &&
            JSON.stringify(before.positions) === JSON.stringify(after.positions)
        ) {
            return;
        }
        this.undoStack.push(before);
        if (this.undoStack.length > 50) {
            this.undoStack.shift();
        }
        this.redoStack.length = 0;
        // Every edit branch already reloaded (and therefore posted a model) before this runs, so
        // posting again would rebuild the whole webview — and re-run its edge routing — a second
        // time for two boolean flags. `saveLayout` posts nothing at all, and the webview already
        // holds the positions it just sent, so a history-only message is enough for both.
        this.postHistory();
    }

    /** Undo/redo availability on its own, so a completed edit never costs a second model rebuild. */
    private postHistory(): void {
        void this.panel?.webview.postMessage({
            type: 'history',
            undo: this.undoStack.length > 0,
            redo: this.redoStack.length > 0,
        });
    }

    private async applyEdit(snapshot: EditSnapshot): Promise<void> {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        replaceCanvasDoc(root, snapshot.doc);
        writeLayout(root, snapshot.positions);
        // A queued drag would otherwise land after the restore and undo our undo.
        clearTimeout(this.layoutTimer);
        this.pendingLayout = {};
        this.doc = loadMapDoc(root).doc;
        this.positions = snapshot.positions;
        this.refresh();
    }

    private async undoEdit(): Promise<void> {
        const snapshot = this.undoStack.pop();
        if (!snapshot) {
            return;
        }
        this.redoStack.push(this.snapshotNow());
        await this.applyEdit(snapshot);
    }

    private async redoEdit(): Promise<void> {
        const snapshot = this.redoStack.pop();
        if (!snapshot) {
            return;
        }
        this.undoStack.push(this.snapshotNow());
        await this.applyEdit(snapshot);
    }

    /** Export the L0 map as an editable draw.io document (the file belongs to the user). */
    private async saveDrawio(name?: string): Promise<void> {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        const model = this.buildModelAt(0, undefined, { fold: false });
        const base = name || path.basename(root) || 'cfiwv-canvas';
        const result = drawioFromModel(model, { name: base });
        if (result.nodes === 0) {
            void vscode.window.showWarningMessage('cfiwv: 画布还是空的，没有可导出的节点。');
            return;
        }
        const target = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(root, `${base}.drawio`)),
            filters: { 'draw.io': ['drawio'], XML: ['xml'] },
        });
        if (!target) {
            return;
        }
        await vscode.workspace.fs.writeFile(target, Buffer.from(result.xml, 'utf8'));
        const dropped = droppedEdges(model, result).length;
        const skipped = dropped > 0 ? `，跳过 ${dropped} 条悬空边` : '';
        void vscode.window.showInformationMessage(
            `cfiwv: 已导出 ${result.nodes} 个节点 / ${result.edges} 条边 / ${result.modules} 个模块 → ${path.basename(target.fsPath)}${skipped}`,
        );
    }

    private enterGroup(id?: string): void {
        if (!id) {
            return;
        }
        const group: GroupBox | undefined = this.doc.groups.find((entry) => entry.id === id);
        if (!group) {
            return;
        }
        this.stack.push({ level: this.level, parentGroupId: this.parentGroupId });
        // Drilling always goes one level down, whatever the depth: a group of L2 modules is
        // an L3, and entering it shows its L2 children.
        this.level = Math.max(0, group.level - 1) as CanvasLevel;
        this.parentGroupId = group.id;
        this.post();
    }

    /** A separate message from the drill-down `highlight`: the two must not overwrite each other. */
    private postExplainStep(result: ExplainResult, index: number): void {
        const step = result.steps[index];
        if (!step) {
            return;
        }
        const bands = step.groupChain.map((group) => group.id);
        void this.panel?.webview.postMessage({
            type: 'explainHighlight',
            syms: [step.sym],
            bands,
            stepId: step.id,
            index,
            total: result.steps.length,
        });
    }

    private edgeEnds(id: string): { from: string; to: string } | undefined {
        const match = /^(?:edge|agg):(.+)->(.+)$/.exec(id);
        if (!match) {
            return undefined;
        }
        return { from: match[1], to: match[2] };
    }

    private labelMap(): Record<string, string> {
        const labels: Record<string, string> = {};
        for (const [sym, annotation] of Object.entries(this.doc.symbols)) {
            if (annotation.label) {
                labels[sym] = annotation.label;
            }
        }
        return labels;
    }

    private queueLayout(delta: Record<string, Point>): void {
        if (typeof delta !== 'object' || delta === null) {
            return;
        }
        for (const [key, point] of Object.entries(delta)) {
            if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
                this.positions[key] = { x: point.x, y: point.y };
                this.pendingLayout[key] = { x: point.x, y: point.y };
            }
        }
        clearTimeout(this.layoutTimer);
        this.layoutTimer = setTimeout(() => this.flushLayout(), SAVE_LAYOUT_DELAY_MS);
    }

    /** Write an exported PNG that the webview rendered (base64 data URL). */
    /** Write the current frame as an authored diagram and open it, so "this frame needs a picture" is one click. */
    private createFrameView(sceneId?: string, stepIndex?: number, kindArg?: string) {
        const scene = this.playScenes.find((entry) => entry.id === sceneId) ?? this.playScenes[0];
        if (!scene) {
            return {
                sceneId: '',
                stepIndex: 0,
                kind: 'swimlane',
                title: '还没有场景',
                text: '先在 .cfiwv/scenes.yaml 里写一个场景，再回来生成图。',
                issues: [{ code: 'VIEW-FRAME-EMPTY', severity: 'error', detail: '没有可用的场景' }],
            };
        }
        const index = Math.max(0, Math.min(scene.steps.length - 1, Math.round(stepIndex ?? 0)));
        const step = scene.steps[index];
        const level = (step ? step.level : 0) as CanvasLevel;
        const model = this.buildModelAt(level, undefined, { fold: false });
        const viewId = nextFrameViewId(
            scene,
            step?.frameId,
            isViewKind(kindArg) ? kindArg : '',
            this.views.map((view) => view.id)
        );
        const result = buildFrameView(scene, index, model, {
            id: viewId,
            ...(isViewKind(kindArg) ? { kind: kindArg } : {}),
        });
        const issues = result.issues.map((entry) => ({ code: entry.code, severity: entry.severity, detail: entry.detail }));
        if (!result.view || result.issues.some((entry) => entry.severity === 'error')) {
            return {
                sceneId: scene.id,
                stepIndex: index,
                kind: result.view ? result.view.kind : 'swimlane',
                title: '这一帧还不能成图',
                text: result.issues.map((entry) => `${entry.code}: ${entry.detail}`).join('\n'),
                issues,
            };
        }
        // Never write a view the validator would reject: build → validate the single view first.
        const single = validateViews(
            { [level]: model } as Partial<Record<0 | 1 | 2, ReturnType<typeof this.buildModelAt>>>,
            { schema: VIEWS_SCHEMA, views: [result.view] }
        );
        const singleErrors = single.issues.filter((entry) => entry.severity === 'error');
        if (singleErrors.length > 0) {
            return {
                sceneId: scene.id,
                stepIndex: index,
                kind: result.view.kind,
                title: '这一帧生成的图没通过校验',
                text: singleErrors.map((entry) => `${entry.code}: ${entry.detail}`).join('\n'),
                issues: [...issues, ...singleErrors.map((entry) => ({ code: entry.code, severity: entry.severity, detail: entry.detail }))],
            };
        }
        const written = appendView(this.workspaceRoot() ?? '', result.view);
        if (!written.written) {
            return {
                sceneId: scene.id,
                stepIndex: index,
                kind: result.view.kind,
                title: '写 views.yaml 失败',
                text: written.error ?? 'unknown error',
                issues: [...issues, { code: 'VIEW-WRITE', severity: 'warn', detail: written.error ?? '' }],
            };
        }
        this.reloadViews();
        const opened = this.projectStepView(scene.id, index, result.view.kind, result.view.id);
        if (!opened.viewId) {
            // The write landed but the loaded model rejected the view: show the YAML + reasons
            // instead of a vague "图没找到".
            return {
                ...opened,
                title: '图已写入，但当前模型还画不出来',
                text: viewYaml(result.view),
                issues: [...issues, ...opened.issues],
            };
        }
        return { ...opened, issues: [...issues, ...opened.issues] };
    }

    /** Re-read views.yaml after the workspace wrote it, keeping the canvas in sync. */
    private reloadViews(): void {
        const root = this.workspaceRoot();
        if (!root) {
            return;
        }
        const loaded = loadViews(root);
        if (loaded.error || loaded.doc === undefined) {
            return;
        }
        const rawViews = ((loaded.doc as { views?: Array<{ level?: unknown }> }).views || []);
        const wanted = new Set(rawViews.map((item) => item.level));
        const models: Partial<Record<0 | 1 | 2, ReturnType<typeof this.buildModelAt>>> = {};
        for (const lv of [0, 1, 2] as const) {
            if (!wanted.has(lv)) {
                continue;
            }
            models[lv] = this.buildModelAt(lv, undefined, { fold: false });
        }
        const report = validateViews(models, loaded.doc);
        this.views = report.views;
    }

    /** One step -> ViewSpec + Mermaid text (the drawer draws spec, copy takes text). */
    private projectStepView(sceneId?: string, stepIndex?: number, kindArg?: string, viewIdArg?: string): {
        sceneId: string;
        stepIndex: number;
        kind: string;
        title: string;
        text: string;
        spec?: ViewSpec;
        viewId?: string;
        level?: number;
        nodes?: number;
        edges?: number;
        issues: Array<{ code: string; severity: string; detail: string }>;
    } {
        // An authored diagram is just another dressing of the same level: open it by id,
        // keep the scene/step context so the window can still say "which step am I on".
        const authored = viewIdArg ? this.views.find((view) => view.id === viewIdArg) : undefined;
        const scene = this.playScenes.find((entry) => entry.id === sceneId) ?? this.playScenes[0];
        if (viewIdArg && !authored) {
            return {
                sceneId: scene ? scene.id : '',
                stepIndex: scene ? Math.max(0, Math.min(scene.steps.length - 1, Math.round(stepIndex ?? 0))) : 0,
                kind: isViewKind(kindArg) ? kindArg : 'swimlane',
                title: '图没找到',
                text: `views.yaml 里没有 id 为「${viewIdArg}」的图。\n先跑 cfiwv view check 看看引用是否写错。`,
                issues: [{ code: 'VIEW-UNKNOWN', severity: 'error', detail: `没有 id 为「${viewIdArg}」的图` }],
            };
        }
        if (authored) {
            const kind = kindArg === 'framework' && authored.level === 2 ? 'framework' : isViewKind(kindArg) ? kindArg : authored.kind;
            const level = authored.level as CanvasLevel;
            const model = this.buildModelAt(level, undefined, { fold: false });
            const spec = projectView(model, authored, kind === 'framework' ? 'swimlane' : kind);
            return {
                sceneId: scene ? scene.id : '',
                stepIndex: scene ? Math.max(0, Math.min(scene.steps.length - 1, Math.round(stepIndex ?? 0))) : 0,
                kind,
                title: authored.title,
                text: renderMermaid(spec),
                spec,
                viewId: authored.id,
                level,
                nodes: authored.nodes.length,
                edges: spec.edges.length,
                issues: spec.issues.map((issue) => ({ code: issue.code, severity: issue.severity, detail: issue.detail })),
            };
        }
        const kind = isViewKind(kindArg) ? kindArg : 'swimlane';
        if (!scene) {
            return { sceneId: '', stepIndex: 0, kind, title: '投影', text: '还没有场景：先在 .cfiwv/scenes.yaml 里写一个。', issues: [] };
        }
        const index = Math.max(0, Math.min(scene.steps.length - 1, Math.round(stepIndex ?? 0)));
        const step = scene.steps[index];
        if (!step) {
            return { sceneId: scene.id, stepIndex: 0, kind, title: scene.title, text: '这一步没有内容。', issues: [] };
        }
        const model = this.buildModelAt(step.level as CanvasLevel, undefined, { fold: false });
        const spec = projectStep(model, step, kind);
        return {
            sceneId: scene.id,
            stepIndex: index,
            kind: kindArg === 'framework' && step.level === 2 ? 'framework' : kind,
            title: `${scene.title} · ${step.title}`,
            text: renderMermaid(spec),
            spec,
            issues: spec.issues.map((issue) => ({ code: issue.code, severity: issue.severity, detail: issue.detail })),
        };
    }

    private viewWindowPath(root: string): string {
        return path.join(root, '.cfiwv', 'local', 'view-window.json');
    }

    private readViewWindow(root: string): ViewRect | undefined {
        try {
            const raw = JSON.parse(fs.readFileSync(this.viewWindowPath(root), 'utf8')) as { rect?: unknown };
            return normaliseViewRect(raw && raw.rect);
        } catch {
            return undefined;
        }
    }

    private saveViewWindow(rect?: Partial<ViewRect>): void {
        const root = this.workspaceRoot();
        if (!root || !rect) return;
        try {
            fs.mkdirSync(path.dirname(this.viewWindowPath(root)), { recursive: true });
            fs.writeFileSync(this.viewWindowPath(root), JSON.stringify(viewWindowDoc({ rect }), null, 2) + '\n', 'utf8');
        } catch (err) {
            this.log(`saveViewWindow failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.post();
    }

    private async saveImage(dataUrl?: string, name?: string): Promise<void> {
        const root = this.workspaceRoot();
        if (!root || !dataUrl) {
            return;
        }
        const comma = dataUrl.indexOf(',');
        if (!dataUrl.startsWith('data:image/') || comma < 0) {
            void vscode.window.showErrorMessage('CFIWV: 导出的图片数据无效。');
            return;
        }
        if (dataUrl.length > 40 * 1024 * 1024) {
            void vscode.window.showErrorMessage('CFIWV: 图片太大（>30MB），请缩小画布后再导出。');
            return;
        }
        const suggested = path.join(root, name && name.trim() ? name.trim() : 'cfiwv-architecture.png');
        const target = await vscode.window.showSaveDialog({
            title: '导出架构图',
            saveLabel: '导出',
            defaultUri: vscode.Uri.file(suggested),
            filters: { PNG: ['png'] },
        });
        if (!target) {
            return;
        }
        try {
            fs.writeFileSync(target.fsPath, Buffer.from(dataUrl.slice(comma + 1), 'base64'));
            void vscode.window.showInformationMessage(`CFIWV: 已导出 ${path.basename(target.fsPath)}`);
        } catch (err) {
            void vscode.window.showErrorMessage(`CFIWV: 导出失败：${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private flushLayout(): void {
        clearTimeout(this.layoutTimer);
        this.layoutTimer = undefined;
        const root = this.workspaceRoot();
        if (!root || Object.keys(this.pendingLayout).length === 0) {
            return;
        }
        const delta = this.pendingLayout;
        this.pendingLayout = {};
        try {
            const valid = new Set<string>([
                ...this.doc.nodes,
                ...this.doc.groups.map((group) => `group:${group.id}`),
            ]);
            mergeLayout(root, delta, (key) => isArchLayoutKey(key) || valid.has(key));
            this.layoutNote = undefined;
        } catch (err) {
            this.output?.appendLine(`[canvas] cannot save the layout: ${(err as Error).message}`);
        }
    }

    private async openLocation(sym?: string): Promise<void> {
        const root = this.workspaceRoot();
        if (!root || !sym) {
            return;
        }
        const parsed = parseTrailSym(sym);
        const file = parsed.file ?? this.doc.symbols[sym]?.file;
        if (!file) {
            return;
        }
        const uri = vscode.Uri.file(path.join(root, file));
        let document: vscode.TextDocument;
        try {
            document = await vscode.workspace.openTextDocument(uri);
        } catch (err) {
            void vscode.window.showWarningMessage(`CFIWV: 打不开 ${file}：${(err as Error).message}`);
            return;
        }
        const resolved = await this.resolveSymbolLine(document, parsed.qname);
        const stored = this.doc.symbols[sym]?.line ?? 1;
        const line = Math.max(0, Math.min((resolved ?? stored) - 1, Math.max(0, document.lineCount - 1)));
        const position = new vscode.Position(line, 0);
        const panelColumn = this.panel?.viewColumn;
        const target =
            !panelColumn || panelColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
        await vscode.window.showTextDocument(document, {
            viewColumn: target,
            preview: true,
            preserveFocus: false,
            selection: new vscode.Range(position, position),
        });
    }

    /**
     * Symbol ids intentionally carry no line number (see core/sym.ts), so a view must ask the
     * language provider again instead of trusting the annotation written months ago. Falls
     * back to undefined when the document has no provider, and the caller keeps the stored line.
     */
    private async resolveSymbolLine(
        document: vscode.TextDocument,
        qname?: string,
    ): Promise<number | undefined> {
        const leaf = qname ? leafQName(qname) : undefined;
        if (!leaf) {
            return undefined;
        }
        let symbols: Array<vscode.DocumentSymbol | vscode.SymbolInformation>;
        try {
            symbols = (await vscode.commands.executeCommand(
                'vscode.executeDocumentSymbolProvider',
                document.uri,
            )) ?? [];
        } catch {
            return undefined;
        }
        const walk = (list: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[], chain: string[]): number | undefined => {
            for (const symbol of list) {
                const nextChain = chain.concat([symbol.name]);
                const match = nextChain[nextChain.length - 1] === leaf;
                const joined = nextChain.join(QNAME_SEP);
                if (match && (joined === qname || joined.endsWith(QNAME_SEP + leaf))) {
                    const range = symbol instanceof vscode.SymbolInformation
                        ? symbol.location.range
                        : symbol.selectionRange;
                    return range.start.line + 1;
                }
                const children = (symbol as vscode.DocumentSymbol).children;
                if (Array.isArray(children) && children.length > 0) {
                    const found = walk(children, nextChain);
                    if (found !== undefined) {
                        return found;
                    }
                }
            }
            return undefined;
        };
        return walk(Array.isArray(symbols) ? symbols : [], []);
    }

    private async addNodeId(): Promise<string | undefined> {
        const value = await vscode.window.showInputBox({
            title: 'CFIWV: 添加节点',
            placeHolder: '只输入唯一 ID，例如 concept:driver-init 或 function:file.c:init',
            prompt: '首次添加只需要 ID。名称、文件、行号和说明可以稍后由 AI 或属性补充。',
            ignoreFocusOut: true,
            validateInput: (input) => {
                const id = input.trim();
                if (!id) return 'ID 不能为空';
                if (id.startsWith('group:')) return 'group: 是分组引用，请添加节点 ID';
                if (id.length > 300) return 'ID 最多 300 个字符';
                return undefined;
            },
        });
        const id = value?.trim();
        return id || undefined;
    }

    private async pickFunction(): Promise<FocusInfo | undefined> {
        const query = await vscode.window.showInputBox({
            title: 'CFIWV: 选择代码函数接到画布上',
            placeHolder: '函数名片段（留空 = 列出全部符号）',
            ignoreFocusOut: true,
        });
        if (query === undefined) {
            return undefined;
        }
        let symbols: vscode.SymbolInformation[] = [];
        try {
            symbols = (await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
                'vscode.executeWorkspaceSymbolProvider',
                query,
            )) ?? [];
        } catch {
            symbols = [];
        }
        const functions = symbols.filter(
            (symbol) =>
                symbol.kind === vscode.SymbolKind.Function ||
                symbol.kind === vscode.SymbolKind.Method ||
                symbol.kind === vscode.SymbolKind.Constructor,
        );
        if (functions.length === 0) {
            void vscode.window.showInformationMessage('CFIWV: 没找到匹配的函数。');
            return undefined;
        }
        const root = this.workspaceRoot();
        if (!root) {
            return undefined;
        }
        const picked = await vscode.window.showQuickPick(
            functions.slice(0, 200).map((symbol) => {
                const rel = this.relPath(root, symbol.location.uri.fsPath);
                return {
                    label: shortQName(symbol.name),
                    description: `${rel}:${symbol.location.range.start.line + 1}`,
                    detail: symbol.containerName,
                    symbol,
                    rel,
                };
            }),
            { title: 'CFIWV: 选择要接入画布的函数', matchOnDescription: true, ignoreFocusOut: true },
        );
        if (!picked) {
            return undefined;
        }
        try {
            const document = await vscode.workspace.openTextDocument(picked.symbol.location.uri);
            const resolved = await this.resolveAt(document, picked.symbol.location.range.start.line);
            if (resolved) {
                return resolved.focus;
            }
        } catch {
            /* fall through to the plain anchor below */
        }
        const kind: FocusInfo['kind'] =
            picked.symbol.kind === vscode.SymbolKind.Method || picked.symbol.kind === vscode.SymbolKind.Constructor
                ? 'method'
                : 'function';
        return {
            sym: symbolId(kind, picked.rel, [picked.symbol.name]),
            label: shortQName(picked.symbol.name),
            kind,
            file: picked.rel,
            line: picked.symbol.location.range.start.line + 1,
        };
    }

    private html(webview: vscode.Webview, media: vscode.Uri): string {
        const nonce = crypto.randomBytes(16).toString('base64');
        const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'canvas', 'canvas.css'));
        const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dist', 'canvas.js'));
        const csp = [
            `default-src 'none'`,
            `img-src ${webview.cspSource} data:`,
            `style-src 'unsafe-inline' ${webview.cspSource}`,
            `font-src ${webview.cspSource}`,
            `script-src 'nonce-${nonce}'`,
        ].join('; ');
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>CFIWV Canvas</title>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
    }
}
