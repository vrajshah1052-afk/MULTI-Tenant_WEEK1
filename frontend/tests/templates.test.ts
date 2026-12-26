import { describe, expect, it } from "vitest";
import { validateWorkflowGraph } from "@flowcraft/shared";
import { createDefaultNodeData } from "../src/components/editor/nodeTemplates";

describe("Frontend editor templates + shared validator parity", () => {
  it("produces valid node payloads from palette defaults", () => {
    const res = validateWorkflowGraph({
      nodes: [
        { id: "s1", type: "start", position: { x: 0, y: 0 }, data: createDefaultNodeData("start") },
        { id: "t1", type: "task", position: { x: 200, y: 0 }, data: createDefaultNodeData("task", "http") },
        { id: "e1", type: "end", position: { x: 400, y: 0 }, data: createDefaultNodeData("end") },
      ],
      edges: [
        { id: "ed1", source: "s1", target: "t1" },
        { id: "ed2", source: "t1", target: "e1" },
      ],
    });
    expect(res.valid).toBe(true);
    expect(res.executionGraph?.topologicalOrder).toEqual(["s1", "t1", "e1"]);
  });
});
