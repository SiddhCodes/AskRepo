import { useEffect, useMemo, useState, type RefObject } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Search,
} from 'lucide-react';
import type { FileTreeEntry } from '@askrepo/shared';

interface TreeNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  language?: string;
  size?: number;
  children: TreeNode[];
}

function buildFileTree(entries: readonly FileTreeEntry[]): TreeNode[] {
  interface MutableDir {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: TreeNode[];
  }

  const root: MutableDir = {
    name: '',
    path: '',
    dirs: new Map(),
    files: [],
  };

  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i] ?? '';
      const dirPath = current.path ? `${current.path}/${part}` : part;
      let nextDir = current.dirs.get(part);
      if (!nextDir) {
        nextDir = {
          name: part,
          path: dirPath,
          dirs: new Map(),
          files: [],
        };
        current.dirs.set(part, nextDir);
      }
      current = nextDir;
    }

    const fileName = parts[parts.length - 1] ?? entry.path;
    current.files.push({
      name: fileName,
      path: entry.path,
      kind: 'file',
      language: entry.language,
      size: entry.size,
      children: [],
    });
  }

  function toSortedNodes(dir: MutableDir): TreeNode[] {
    const dirNodes: TreeNode[] = Array.from(dir.dirs.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((subDir) => ({
        name: subDir.name,
        path: subDir.path,
        kind: 'dir',
        children: toSortedNodes(subDir),
      }));

    const fileNodes = [...dir.files].sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    return [...dirNodes, ...fileNodes];
  }

  return toSortedNodes(root);
}

function getFileIcon(language?: string) {
  switch (language) {
    case 'json':
    case 'yaml':
    case 'toml':
      return <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-500" />;
    case 'markdown':
    case 'text':
      return <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />;
    case 'typescript':
    case 'tsx':
      return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--blue-500)]" />;
    case 'javascript':
    case 'jsx':
      return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-yellow-500" />;
    case 'python':
      return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />;
    default:
      return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />;
  }
}

interface FileExplorerProps {
  repoName: string;
  fileTree: readonly FileTreeEntry[];
  selectedFilePath: string | null;
  onSelectFile: (filePath: string) => void;
  filterInputRef?: RefObject<HTMLInputElement | null>;
}

export function FileExplorer({
  repoName,
  fileTree,
  selectedFilePath,
  onSelectFile,
  filterInputRef,
}: FileExplorerProps) {
  const [filter, setFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const entry of fileTree) {
      const firstSlash = entry.path.indexOf('/');
      if (firstSlash !== -1) {
        initial.add(entry.path.slice(0, firstSlash));
      }
    }
    return initial;
  });

  useEffect(() => {
    if (!selectedFilePath) return;
    const parts = selectedFilePath.split('/');
    if (parts.length <= 1) return;

    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        const segment = parts[i];
        if (!segment) continue;
        acc = acc ? `${acc}/${segment}` : segment;
        next.add(acc);
      }
      return next;
    });
  }, [selectedFilePath]);

  const filteredEntries = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return fileTree;
    return fileTree.filter((entry) =>
      entry.path.toLowerCase().includes(query),
    );
  }, [fileTree, filter]);

  const treeNodes = useMemo(
    () => buildFileTree(filteredEntries),
    [filteredEntries],
  );

  const isSearching = filter.trim().length > 0;

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  };

  const renderNode = (node: TreeNode, depth: number) => {
    if (node.kind === 'dir') {
      const isExpanded = isSearching || expandedDirs.has(node.path);
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => toggleDir(node.path)}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-[5px] py-1 pr-2 text-left text-[12px] text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
            )}
            {isExpanded ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--blue-500)]" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
          {isExpanded && (
            <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
          )}
        </div>
      );
    }

    const isSelected = selectedFilePath === node.path;
    return (
      <button
        key={node.path}
        type="button"
        onClick={() => onSelectFile(node.path)}
        style={{ paddingLeft: `${depth * 12 + 22}px` }}
        title={node.path}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-[5px] py-1 pr-2 text-left text-[12px] transition ${isSelected
          ? 'bg-[var(--gray-100)] font-medium text-[var(--gray-1000)]'
          : 'text-[var(--gray-900)] hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]'
          }`}
      >
        {getFileIcon(node.language)}
        <span className="truncate font-mono text-[11.5px]">{node.name}</span>
      </button>
    );
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-r border-[var(--gray-200)] bg-[var(--bg-200)] lg:w-60 xl:w-64">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--gray-200)] px-3">
        <span className="truncate font-mono text-[11px] font-semibold tracking-wider text-[var(--gray-900)] uppercase">
          {repoName}
        </span>
        <span className="tabular-nums font-mono text-[10px] text-[var(--gray-700)]">
          {fileTree.length}
        </span>
      </div>

      <div className="border-b border-[var(--gray-200)] p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--gray-700)]" />
          <input
            ref={filterInputRef}
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter files..."
            aria-label="Filter repository files"
            className="w-full rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] py-1 pr-2.5 pl-8 text-xs text-[var(--gray-1000)] outline-none transition placeholder:text-[var(--gray-700)] focus:border-[var(--gray-1000)]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5">
        {treeNodes.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-[var(--gray-900)]">
            No files match "{filter}"
          </p>
        ) : (
          treeNodes.map((node) => renderNode(node, 0))
        )}
      </div>
    </aside>
  );
}
