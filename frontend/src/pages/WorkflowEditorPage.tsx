import * as React from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCopy,
  Download,
  History,
  LayoutGrid,
  Loader2,
  Maximize2,
  Play,
  Redo2,
  Save,
  Undo2,
  Upload,
} from "lucide-react";
import {
  validateWorkflowGraph,
  wouldCreateCycle,
  type FlowEdge,
  type FlowNode,
  type FlowNodeType,
  type TaskKind,
  type ValidationIssue,
  type WorkflowGraphInput,
} from "@flowcraft/shared";
import { api } from "@/lib/api";
import { applyDagreLayout } from "@/lib/layout";
import { useAppStore } from "@/stores/appStore";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/card";
import { NodePalette } from "@/components/editor/NodePalette";
import {
  ConditionNode,
  EndNode,
  StartNode,
  TaskNode,
} from "@/components/editor/WorkflowNodes";
import { FlowEdge as FlowEdgeComponent } from "@/components/editor/FlowEdge";

const WORKFLOW_NODE_TYPES = {
  start: StartNode,
  task: TaskNode,
  condition: ConditionNode,
  end: EndNode,
};

const WORKFLOW_EDGE_TYPES = {
  flow: FlowEdgeComponent,
};
import { InspectorPanel } from "@/components/editor/InspectorPanel";
import { ValidationPanel } from "@/components/editor/ValidationPanel";
import { VersionDrawer } from "@/components/editor/VersionDrawer";
import { RunLauncherModal } from "@/components/runs/RunLauncherModal";
import { createDefaultNodeData } from "@/components/editor/nodeTemplates";
import { cn } from "@/lib/utils";

interface HistoryEntry {
  nodes: Node[];
  edges: Edge[];
}

const MAX_HISTORY = 50;

function stripVisualMeta(data: Record<string, unknown>): Record<string, unknown> {
  const { invalid: _i, inCycle: _c, errorCount: _e, ...rest } = data;
  return rest;
}

function toGraphInput(nodes: Node[], edges: Edge[]): WorkflowGraphInput {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: (n.type ?? "task") as FlowNodeType,
      position: n.position,
      data: stripVisualMeta(n.data as Record<string, unknown>) as unknown as FlowNode["data"],
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
      label: typeof e.label === "string" ? e.label : undefined,
    })) as FlowEdge[],
  };
}

function EditorInner() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const reactFlow = useReactFlow();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = React.useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [runOpen, setRunOpen] = React.useState(false);
  const [saveState, setSaveState] = React.useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [shakeCanvas, setShakeCanvas] = React.useState(false);
  const [clipboard, setClipboard] = React.useState<Node[]>([]);

  const historyRef = React.useRef<HistoryEntry[]>([]);
  const historyIdxRef = React.useRef<number>(-1);
  const [canUndo, setCanUndo] = React.useState(false);
  const [canRedo, setCanRedo] = React.useState(false);
  const hydratedRef = React.useRef(false);
  const autosaveTimerRef = React.useRef<number | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const { data: workflow, isLoading } = useQuery({
    queryKey: ["workflow", activeTenant?.id, id],
    queryFn: () => api.workflows.get(id),
    enabled: Boolean(activeTenant && id),
  });

  const { data: versions = [] } = useQuery({
    queryKey: ["workflow-versions", activeTenant?.id, id],
    queryFn: () => api.workflows.versions(id),
    enabled: Boolean(activeTenant && id),
  });

  const pushHistory = React.useCallback((n: Node[], e: Edge[]) => {
    const entry: HistoryEntry = {
      nodes: structuredClone(n),
      edges: structuredClone(e),
    };
    const nextStack = historyRef.current.slice(0, historyIdxRef.current + 1);
    nextStack.push(entry);
    if (nextStack.length > MAX_HISTORY) nextStack.shift();
    historyRef.current = nextStack;
    historyIdxRef.current = nextStack.length - 1;
    setCanUndo(historyIdxRef.current > 0);
    setCanRedo(false);
  }, []);

  // Hydrate workflow graph once per workflow ID
  React.useEffect(() => {
    if (!workflow) return;
    const initNodes: Node[] = workflow.draft.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      data: n.data as unknown as Record<string, unknown>,
    }));
    const initEdges: Edge[] = workflow.draft.edges.map((e) => ({
      id: e.id,
      type: "flow",
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
      label: e.label,
    }));
    setNodes(initNodes);
    setEdges(initEdges);
    historyRef.current = [{ nodes: structuredClone(initNodes), edges: structuredClone(initEdges) }];
    historyIdxRef.current = 0;
    setCanUndo(false);
    setCanRedo(false);
    hydratedRef.current = true;
    setSaveState("saved");
    setTimeout(() => reactFlow.fitView({ padding: 0.2 }), 80);
  }, [workflow, setNodes, setEdges, reactFlow]);

  // Live DAG validation on every graph change
  const validation = React.useMemo(() => {
    return validateWorkflowGraph(toGraphInput(nodes, edges));
  }, [nodes, edges]);

  // Compute node & edge visual annotations (without mutating core node data in state)
  const decoratedNodes = React.useMemo(() => {
    const errCounts = new Map<string, number>();
    for (const issue of validation.errors) {
      for (const nid of issue.nodeIds) {
        errCounts.set(nid, (errCounts.get(nid) ?? 0) + 1);
      }
    }
    const cycleSet = new Set(validation.cycleNodeIds);
    return nodes.map((n) => ({
      ...n,
      data: {
        ...n.data,
        invalid: errCounts.has(n.id),
        inCycle: cycleSet.has(n.id),
        errorCount: errCounts.get(n.id) ?? 0,
      },
    }));
  }, [nodes, validation]);

  const decoratedEdges = React.useMemo(() => {
    const cycleEdgeSet = new Set(validation.cycleEdgeIds);
    return edges.map((e) => ({
      ...e,
      type: "flow",
      data: { ...(e.data ?? {}), isCycle: cycleEdgeSet.has(e.id) },
    }));
  }, [edges, validation.cycleEdgeIds]);

  const saveDraftMutation = useMutation({
    mutationFn: (graph: WorkflowGraphInput) =>
      api.workflows.update(id, { draft: graph }),
    onSuccess: () => {
      setSaveState("saved");
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: () => {
      setSaveState("error");
    },
  });

  // Debounced autosave
  React.useEffect(() => {
    if (!hydratedRef.current || !workflow) return;
    setSaveState("dirty");
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      setSaveState("saving");
      saveDraftMutation.mutate(toGraphInput(nodes, edges));
    }, 900);
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges]);

  const triggerInvalidFeedback = React.useCallback(
    (msg: string) => {
      setShakeCanvas(false);
      requestAnimationFrame(() => setShakeCanvas(true));
      setTimeout(() => setShakeCanvas(false), 400);
      pushToast({ title: "Blocked connection", description: msg, variant: "error" });
    },
    [pushToast]
  );

  const isValidConnection = React.useCallback(
    (conn: Connection | Edge) => {
      if (!conn.source || !conn.target) return false;
      if (conn.source === conn.target) return false;
      const srcNode = nodes.find((n) => n.id === conn.source);
      const tgtNode = nodes.find((n) => n.id === conn.target);
      if (srcNode?.type === "end") return false;
      if (tgtNode?.type === "start") return false;
      if (
        wouldCreateCycle(
          edges.map((e) => ({ source: e.source, target: e.target })),
          conn.source,
          conn.target
        )
      ) {
        return false;
      }
      return true;
    },
    [nodes, edges]
  );

  const onConnect = React.useCallback(
    (conn: Connection) => {
      if (!isValidConnection(conn)) {
        triggerInvalidFeedback(
          conn.source === conn.target
            ? "Self-loops are not allowed."
            : "This connection would create a cycle or violate Start/End handle rules."
        );
        return;
      }
      const edge: Edge = {
        ...conn,
        id: `e_${conn.source}_${conn.sourceHandle ?? "out"}_${conn.target}_${Date.now().toString(36)}`,
        type: "flow",
        label:
          conn.sourceHandle === "true" || conn.sourceHandle === "false"
            ? conn.sourceHandle
            : undefined,
      };
      setEdges((eds) => {
        const next = addEdge(edge, eds);
        pushHistory(nodes, next);
        return next;
      });
    },
    [isValidConnection, triggerInvalidFeedback, nodes, setEdges, pushHistory]
  );

  const addNodeAt = React.useCallback(
    (type: FlowNodeType, taskKind?: TaskKind, position?: { x: number; y: number }) => {
      const nodeId = `${type}_${Date.now().toString(36)}`;
      const pos =
        position ??
        reactFlow.screenToFlowPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 2 - 40,
        });
      const newNode: Node = {
        id: nodeId,
        type,
        position: {
          x: Math.round(pos.x / 16) * 16,
          y: Math.round(pos.y / 16) * 16,
        },
        data: createDefaultNodeData(type, taskKind) as unknown as Record<string, unknown>,
      };
      setNodes((nds) => {
        const next = [...nds, newNode];
        pushHistory(next, edges);
        return next;
      });
      setSelectedNodeId(nodeId);
    },
    [reactFlow, setNodes, edges, pushHistory]
  );

  const onDrop = React.useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData("application/flowcraft-node");
      if (!raw) return;
      const payload = JSON.parse(raw) as { type: FlowNodeType; taskKind?: TaskKind };
      const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeAt(payload.type, payload.taskKind, pos);
    },
    [reactFlow, addNodeAt]
  );

  const handleUndo = React.useCallback(() => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    const snap = historyRef.current[historyIdxRef.current];
    setNodes(structuredClone(snap.nodes));
    setEdges(structuredClone(snap.edges));
    setCanUndo(historyIdxRef.current > 0);
    setCanRedo(true);
  }, [setNodes, setEdges]);

  const handleRedo = React.useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current += 1;
    const snap = historyRef.current[historyIdxRef.current];
    setNodes(structuredClone(snap.nodes));
    setEdges(structuredClone(snap.edges));
    setCanUndo(true);
    setCanRedo(historyIdxRef.current < historyRef.current.length - 1);
  }, [setNodes, setEdges]);

  // Keyboard shortcuts (Undo/Redo/Copy/Paste/Save)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (inInput) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
        e.preventDefault();
        handleRedo();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setSaveState("saving");
        saveDraftMutation.mutate(toGraphInput(nodes, edges));
      } else if (mod && e.key.toLowerCase() === "c") {
        const selected = nodes.filter((n) => n.selected);
        if (selected.length > 0) setClipboard(structuredClone(selected));
      } else if (mod && e.key.toLowerCase() === "v" && clipboard.length > 0) {
        e.preventDefault();
        const clones: Node[] = clipboard.map((n) => ({
          ...structuredClone(n),
          id: `${n.type}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          position: { x: n.position.x + 48, y: n.position.y + 48 },
          selected: true,
        }));
        setNodes((nds) => {
          const next = [...nds.map((x) => ({ ...x, selected: false })), ...clones];
          pushHistory(next, edges);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleUndo, handleRedo, nodes, edges, clipboard, setNodes, pushHistory, saveDraftMutation]);

  const handleAutoLayout = () => {
    const laidOut = applyDagreLayout(nodes, edges, "LR");
    setNodes(laidOut);
    pushHistory(laidOut, edges);
    setTimeout(() => reactFlow.fitView({ padding: 0.2 }), 60);
  };

  const handleExport = () => {
    const payload = {
      workflowName: workflow?.name ?? "workflow",
      graph: toGraphInput(nodes, edges),
      executionGraph: validation.executionGraph,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(workflow?.name ?? "flowcraft").toLowerCase().replace(/\s+/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const g: WorkflowGraphInput = parsed.graph ?? parsed;
        if (!Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
          throw new Error("Invalid JSON graph structure");
        }
        const impNodes: Node[] = g.nodes.map((n) => ({
          id: n.id,
          type: n.type,
          position: n.position,
          data: n.data as unknown as Record<string, unknown>,
        }));
        const impEdges: Edge[] = g.edges.map((ed) => ({
          id: ed.id,
          type: "flow",
          source: ed.source,
          target: ed.target,
          sourceHandle: ed.sourceHandle ?? undefined,
          targetHandle: ed.targetHandle ?? undefined,
          label: ed.label,
        }));
        setNodes(impNodes);
        setEdges(impEdges);
        pushHistory(impNodes, impEdges);
        setTimeout(() => reactFlow.fitView({ padding: 0.2 }), 80);
        pushToast({ title: "Workflow JSON imported", variant: "success" });
      } catch (err) {
        pushToast({
          title: "Import failed",
          description: err instanceof Error ? err.message : "Invalid file",
          variant: "error",
        });
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const publishMutation = useMutation({
    mutationFn: async (notes: string) => {
      await api.workflows.update(id, { draft: toGraphInput(nodes, edges) });
      return api.workflows.publish(id, notes);
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["workflow", activeTenant?.id, id] });
      void queryClient.invalidateQueries({ queryKey: ["workflow-versions", activeTenant?.id, id] });
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      pushToast({
        title: `Published v${res.version.versionNumber}`,
        description: `SHA-256: ${res.version.hash.slice(0, 12)}…`,
        variant: "success",
      });
    },
    onError: (err) => {
      pushToast({
        title: "Publish rejected",
        description: err instanceof Error ? err.message : "Validation failed",
        variant: "error",
      });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (versionNumber: number) =>
      api.workflows.restoreVersion(id, versionNumber),
    onSuccess: (wf) => {
      const rNodes: Node[] = wf.draft.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        data: n.data as unknown as Record<string, unknown>,
      }));
      const rEdges: Edge[] = wf.draft.edges.map((e) => ({
        id: e.id,
        type: "flow",
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? undefined,
        targetHandle: e.targetHandle ?? undefined,
        label: e.label,
      }));
      setNodes(rNodes);
      setEdges(rEdges);
      pushHistory(rNodes, rEdges);
      setDrawerOpen(false);
      pushToast({ title: "Version restored into draft", variant: "success" });
    },
  });

  const handleFocusIssue = (issue: ValidationIssue) => {
    const targetNodeId = issue.nodeIds[0];
    if (targetNodeId) {
      const target = nodes.find((n) => n.id === targetNodeId);
      if (target) {
        setSelectedNodeId(target.id);
        setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === target.id })));
        reactFlow.setCenter(target.position.x + 110, target.position.y + 40, {
          zoom: 1.15,
          duration: 320,
        });
      }
    }
  };

  const selectedNode = React.useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  if (isLoading) {
    return (
      <div className="p-6">
        <Skeleton className="h-[calc(100vh-110px)] w-full" />
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-56px)] flex-col overflow-hidden">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/80 px-3 py-2 backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => navigate("/")}
            aria-label="Back to dashboard"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold">{workflow?.name ?? "Editor"}</h1>
              <Badge variant={workflow?.status === "published" ? "info" : "secondary"}>
                {workflow?.status === "published"
                  ? `v${workflow.latestVersion}`
                  : "draft"}
              </Badge>
            </div>
          </div>
          <div className="ml-2 flex items-center gap-1 text-[11px] text-muted-foreground">
            {saveState === "saving" && (
              <>
                <Loader2 className="h-3 w-3 animate-spin" /> Saving…
              </>
            )}
            {saveState === "saved" && (
              <>
                <CheckCircle2 className="h-3 w-3 text-emerald-500" /> Saved
              </>
            )}
            {saveState === "dirty" && <span>Unsaved changes</span>}
            {saveState === "error" && (
              <span className="text-destructive">Save failed</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleAutoLayout}
            title="Auto-layout with dagre"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Auto-layout</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => reactFlow.fitView({ padding: 0.2 })}
            title="Zoom to fit"
            aria-label="Zoom to fit"
          >
            <Maximize2 className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              navigator.clipboard.writeText(
                JSON.stringify(validation.executionGraph ?? toGraphInput(nodes, edges), null, 2)
              );
              pushToast({ title: "ExecutionGraph JSON copied", variant: "success" });
            }}
            title="Copy ExecutionGraph JSON"
            aria-label="Copy JSON"
          >
            <ClipboardCopy className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleExport}
            title="Export JSON"
            aria-label="Export JSON"
          >
            <Download className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => fileInputRef.current?.click()}
            title="Import JSON"
            aria-label="Import JSON"
          >
            <Upload className="h-4 w-4" />
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            onChange={handleImportFile}
            className="hidden"
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSaveState("saving");
              saveDraftMutation.mutate(toGraphInput(nodes, edges));
            }}
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!workflow || workflow.latestVersion < 1}
            onClick={() => setRunOpen(true)}
            title="Run published version"
          >
            <Play className="h-3.5 w-3.5" />
            Run
          </Button>
          <Button size="sm" onClick={() => setDrawerOpen(true)}>
            <History className="h-3.5 w-3.5" />
            Versions &amp; Publish
          </Button>
        </div>
      </div>

      {/* Main workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <NodePalette onQuickAdd={(type, kind) => addNodeAt(type, kind)} />

        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className={cn("relative min-h-0 flex-1", shakeCanvas && "animate-shake")}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
            }}
            onDrop={onDrop}
          >
            <ReactFlow
              nodes={decoratedNodes}
              edges={decoratedEdges}
              nodeTypes={WORKFLOW_NODE_TYPES}
              edgeTypes={WORKFLOW_EDGE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
              onPaneClick={() => setSelectedNodeId(null)}
              snapToGrid
              snapGrid={[16, 16]}
              fitView
              deleteKeyCode={["Backspace", "Delete"]}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1.2}
                color="hsl(var(--muted-foreground) / 0.25)"
              />
              <Controls />
              <MiniMap
                nodeStrokeWidth={3}
                nodeColor={(n) =>
                  n.type === "start"
                    ? "#10b981"
                    : n.type === "condition"
                      ? "#f59e0b"
                      : n.type === "end"
                        ? "#ef4444"
                        : "#3b82f6"
                }
                maskColor="rgba(10, 12, 20, 0.55)"
              />
            </ReactFlow>
          </div>

          <ValidationPanel
            validation={validation}
            onFocusIssue={handleFocusIssue}
          />
        </div>

        <InspectorPanel
          node={selectedNode}
          onChange={(nodeId, nextData) => {
            setNodes((nds) => {
              const next = nds.map((n) =>
                n.id === nodeId ? { ...n, data: nextData } : n
              );
              return next;
            });
          }}
          onDelete={(nodeId) => {
            setNodes((nds) => {
              const nextN = nds.filter((n) => n.id !== nodeId);
              const nextE = edges.filter(
                (e) => e.source !== nodeId && e.target !== nodeId
              );
              setEdges(nextE);
              pushHistory(nextN, nextE);
              return nextN;
            });
            setSelectedNodeId(null);
          }}
        />
      </div>

      <VersionDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        versions={versions}
        canPublish={validation.valid}
        publishing={publishMutation.isPending}
        onPublish={(notes) => publishMutation.mutate(notes)}
        onRestore={(ver) => restoreMutation.mutate(ver)}
      />
      <RunLauncherModal
        open={runOpen}
        onClose={() => setRunOpen(false)}
        initialWorkflowId={id}
      />
    </div>
  );
}

export function WorkflowEditorPage() {
  return (
    <ReactFlowProvider>
      <EditorInner />
    </ReactFlowProvider>
  );
}
