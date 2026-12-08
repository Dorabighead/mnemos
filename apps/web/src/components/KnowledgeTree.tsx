import { useMemo, useState } from "react";
import { getNodeColor, type GraphNode } from "@mnemos/shared";

interface TreeFolder {
  name: string;
  path: string;
  folders: Map<string, TreeFolder>;
  nodes: GraphNode[];
}

function buildTree(nodes: GraphNode[]): TreeFolder {
  const root: TreeFolder = { name: "", path: "", folders: new Map(), nodes: [] };
  for (const n of nodes) {
    const parts = n.relPath.replace(/\\/g, "/").split("/").filter(Boolean);
    const dirParts = parts.slice(0, -1);
    let curr = root;
    let accPath = "";
    for (const seg of dirParts) {
      accPath = accPath ? `${accPath}/${seg}` : seg;
      let next = curr.folders.get(seg);
      if (!next) {
        next = { name: seg, path: accPath, folders: new Map(), nodes: [] };
        curr.folders.set(seg, next);
      }
      curr = next;
    }
    curr.nodes.push(n);
  }
  return root;
}

function countNodes(folder: TreeFolder): number {
  let total = folder.nodes.length;
  for (const sub of folder.folders.values()) {
    total += countNodes(sub);
  }
  return total;
}

interface KnowledgeTreeProps {
  nodes: GraphNode[];
  selectedId: string | null;
  onSelectNode: (id: string) => void;
}

export function KnowledgeTree({ nodes, selectedId, onSelectNode }: KnowledgeTreeProps) {
  const root = useMemo(() => buildTree(nodes), [nodes]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [initialized, setInitialized] = useState(false);

  if (!initialized && nodes.length > 40 && root.folders.size > 0) {
    setCollapsed(new Set([...root.folders.values()].map((f) => f.path)));
    setInitialized(true);
  }

  const toggle = (folderPath: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const renderFolder = (folder: TreeFolder, depth: number) => {
    const subFolders = [...folder.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
    const sortedNodes = [...folder.nodes].sort((a, b) => a.title.localeCompare(b.title));

    return (
      <div key={folder.path || "__root__"}>
        {subFolders.map((sub) => {
          const isCollapsed = collapsed.has(sub.path);
          const total = countNodes(sub);
          return (
            <div key={sub.path}>
              <button
                className="tree-folder-row"
                style={{ paddingLeft: 8 + depth * 14 }}
                onClick={() => toggle(sub.path)}
              >
                <span className="tree-caret">{isCollapsed ? "▸" : "▾"}</span>
                {depth === 0 && (
                  <span
                    className="type-dot"
                    style={{ background: getNodeColor("note", `${sub.name}/_`) }}
                  />
                )}
                <span className="tree-folder-name">{sub.name}</span>
                <span className="tree-count">{total}</span>
              </button>
              {!isCollapsed && renderFolder(sub, depth + 1)}
            </div>
          );
        })}

        {sortedNodes.map((n) => (
          <button
            key={n.id}
            className={`node-row ${selectedId === n.id ? "active" : ""}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => onSelectNode(n.id)}
          >
            <span className="type-dot" style={{ background: getNodeColor(n.cardType, n.relPath) }} />
            <span className="node-row-title">{n.title}</span>
          </button>
        ))}
      </div>
    );
  };

  return <div className="tree-root">{renderFolder(root, 0)}</div>;
}
