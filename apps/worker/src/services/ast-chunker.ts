import { createRequire } from 'node:module';
import type ParserType from 'tree-sitter';
import type { ChunkType } from '@askrepo/shared';

const require = createRequire(import.meta.url);
const Parser = require('tree-sitter') as typeof ParserType;
const TypeScriptGrammars =
  require('tree-sitter-typescript') as typeof import('tree-sitter-typescript');
const JavaScriptGrammar =
  require('tree-sitter-javascript') as typeof import('tree-sitter-javascript');
const PythonGrammar =
  require('tree-sitter-python') as typeof import('tree-sitter-python');

export interface ExtractedCodeChunk {
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
}

export interface ChunkOptions {
  maxLinesPerChunk?: number;
  maxCharsPerChunk?: number;
  overlapLines?: number;
  mergeSmallChunks?: boolean;
  minLinesPerChunk?: number;
  minCharsPerChunk?: number;
  maxMergeLines?: number;
  maxMergeChars?: number;
}

const DEFAULT_MAX_LINES = 100;
const DEFAULT_MAX_CHARS = 4000;
const DEFAULT_OVERLAP_LINES = 10;
const DEFAULT_MIN_MERGE_LINES = 40;
const DEFAULT_MIN_MERGE_CHARS = 1200;
const DEFAULT_MAX_MERGE_LINES = 80;
const DEFAULT_MAX_MERGE_CHARS = 2000;

type SyntaxNode = ParserType.SyntaxNode;

const LANGUAGE_GRAMMARS: Readonly<Record<string, ParserType.Language>> = {
  typescript: TypeScriptGrammars.typescript,
  tsx: TypeScriptGrammars.tsx,
  javascript: JavaScriptGrammar,
  jsx: JavaScriptGrammar,
  python: PythonGrammar,
};

function createParser(language: string): ParserType | null {
  const grammar = LANGUAGE_GRAMMARS[language];
  if (!grammar) {
    return null;
  }
  const parser = new Parser();
  parser.setLanguage(grammar);
  return parser;
}

function getLineSlice(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): string {
  return lines.slice(startLine - 1, endLine).join('\n');
}

function getNodeLineRange(
  node: SyntaxNode,
  totalLines: number,
): { startLine: number; endLine: number } {
  const startLine = Math.max(1, node.startPosition.row + 1);
  let endLine = node.endPosition.row + 1;
  if (node.endPosition.column === 0 && node.endPosition.row > node.startPosition.row) {
    endLine = node.endPosition.row;
  }
  endLine = Math.min(totalLines, Math.max(startLine, endLine));
  return { startLine, endLine };
}

export function splitByLines(params: {
  filePath: string;
  language: string;
  content: string;
  chunkType?: ChunkType;
  symbolName?: string;
  startLineOffset?: number;
  options?: ChunkOptions;
}): ExtractedCodeChunk[] {
  const maxLines = params.options?.maxLinesPerChunk ?? DEFAULT_MAX_LINES;
  const maxChars = params.options?.maxCharsPerChunk ?? DEFAULT_MAX_CHARS;
  const overlapLines = Math.min(
    params.options?.overlapLines ?? DEFAULT_OVERLAP_LINES,
    Math.floor(maxLines / 2),
  );
  const chunkType = params.chunkType ?? 'block';
  const offset = params.startLineOffset ?? 1;

  const lines = params.content.split(/\r?\n/);
  if (lines.length === 0) {
    return [];
  }

  const chunks: ExtractedCodeChunk[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    let endIdx = cursor;
    let charCount = 0;

    while (endIdx < lines.length) {
      const line = lines[endIdx] ?? '';
      const nextCharCount = charCount + line.length + (endIdx > cursor ? 1 : 0);
      const lineCount = endIdx - cursor + 1;

      if (endIdx > cursor && (lineCount > maxLines || nextCharCount > maxChars)) {
        break;
      }

      charCount = nextCharCount;
      endIdx++;
    }

    // Try to break cleanly at a blank line near the end of the window
    if (endIdx < lines.length && endIdx - cursor > 15) {
      const searchStart = Math.max(cursor + 10, endIdx - 15);
      for (let probe = endIdx - 1; probe >= searchStart; probe--) {
        if ((lines[probe] ?? '').trim() === '') {
          endIdx = probe + 1;
          break;
        }
      }
    }

    const sliceContent = lines.slice(cursor, endIdx).join('\n');
    if (sliceContent.trim().length > 0) {
      chunks.push({
        filePath: params.filePath,
        language: params.language,
        startLine: offset + cursor,
        endLine: offset + endIdx - 1,
        ...(params.symbolName ? { symbolName: params.symbolName } : {}),
        chunkType,
        content: sliceContent,
      });
    }

    if (endIdx >= lines.length) {
      break;
    }

    const nextCursor = Math.max(cursor + 1, endIdx - overlapLines);
    cursor = nextCursor;
  }

  return chunks;
}

function getIdentifierText(node: SyntaxNode | null): string | undefined {
  if (!node) {
    return undefined;
  }
  const text = node.text.trim();
  return text.length > 0 ? text : undefined;
}

function extractNameFromNode(node: SyntaxNode): string | undefined {
  const byNameField = getIdentifierText(node.childForFieldName('name'));
  if (byNameField) {
    return byNameField;
  }

  for (const child of node.namedChildren) {
    if (
      child.type === 'identifier' ||
      child.type === 'type_identifier' ||
      child.type === 'property_identifier'
    ) {
      return getIdentifierText(child);
    }
  }

  return undefined;
}

function unwrapArrowOrFunctionVariable(
  node: SyntaxNode,
): { chunkType: ChunkType; symbolName?: string } | null {
  if (node.type !== 'lexical_declaration' && node.type !== 'variable_declaration') {
    return null;
  }

  for (const child of node.namedChildren) {
    if (child.type !== 'variable_declarator') {
      continue;
    }
    const valueNode = child.childForFieldName('value');
    if (
      valueNode &&
      (valueNode.type === 'arrow_function' ||
        valueNode.type === 'function_expression' ||
        valueNode.type === 'function')
    ) {
      return {
        chunkType: 'function',
        symbolName: getIdentifierText(child.childForFieldName('name')),
      };
    }
  }

  return null;
}

interface ClassifiedNode {
  chunkType: ChunkType;
  symbolName?: string;
  innerNode: SyntaxNode;
}

function classifyTopLevelNode(node: SyntaxNode): ClassifiedNode | null {
  let target = node;

  if (target.type === 'export_statement') {
    const declaration = target.childForFieldName('declaration');
    if (declaration) {
      target = declaration;
    } else {
      const inner = target.namedChildren.find(
        (c) =>
          c.type !== 'decorator' &&
          c.type !== 'export_clause' &&
          c.type !== 'string',
      );
      if (inner) {
        target = inner;
      }
    }
  }

  if (target.type === 'decorated_definition') {
    const definition = target.childForFieldName('definition');
    if (definition) {
      target = definition;
    }
  }

  switch (target.type) {
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_definition':
      return {
        chunkType: 'function',
        symbolName: extractNameFromNode(target),
        innerNode: target,
      };

    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'class_definition':
      return {
        chunkType: 'class',
        symbolName: extractNameFromNode(target),
        innerNode: target,
      };

    case 'interface_declaration':
    case 'type_alias_declaration':
    case 'enum_declaration':
      return {
        chunkType: 'interface',
        symbolName: extractNameFromNode(target),
        innerNode: target,
      };

    case 'lexical_declaration':
    case 'variable_declaration': {
      const fnInfo = unwrapArrowOrFunctionVariable(target);
      if (fnInfo) {
        return {
          chunkType: fnInfo.chunkType,
          symbolName: fnInfo.symbolName,
          innerNode: target,
        };
      }
      return null;
    }

    default:
      return null;
  }
}

function extractLargeClassChunks(params: {
  filePath: string;
  language: string;
  classNode: SyntaxNode;
  outerNode: SyntaxNode;
  className?: string;
  lines: readonly string[];
  options?: ChunkOptions;
}): ExtractedCodeChunk[] {
  const maxLines = params.options?.maxLinesPerChunk ?? DEFAULT_MAX_LINES;
  const maxChars = params.options?.maxCharsPerChunk ?? DEFAULT_MAX_CHARS;
  const body = params.classNode.childForFieldName('body');
  if (!body) {
    const { startLine, endLine } = getNodeLineRange(
      params.outerNode,
      params.lines.length,
    );
    return splitByLines({
      filePath: params.filePath,
      language: params.language,
      content: getLineSlice(params.lines, startLine, endLine),
      chunkType: 'class',
      symbolName: params.className,
      startLineOffset: startLine,
      options: params.options,
    });
  }

  const chunks: ExtractedCodeChunk[] = [];
  const methodNodes = body.namedChildren.filter(
    (child) =>
      child.type === 'method_definition' ||
      child.type === 'function_definition' ||
      child.type === 'decorated_definition',
  );

  if (methodNodes.length === 0) {
    const { startLine, endLine } = getNodeLineRange(
      params.outerNode,
      params.lines.length,
    );
    return splitByLines({
      filePath: params.filePath,
      language: params.language,
      content: getLineSlice(params.lines, startLine, endLine),
      chunkType: 'class',
      symbolName: params.className,
      startLineOffset: startLine,
      options: params.options,
    });
  }

  const outerRange = getNodeLineRange(params.outerNode, params.lines.length);
  let cursorLine = outerRange.startLine;

  const flushClassGap = (gapEndLine: number): void => {
    if (gapEndLine < cursorLine) {
      return;
    }
    const gapContent = getLineSlice(params.lines, cursorLine, gapEndLine);
    if (gapContent.trim().length > 0) {
      chunks.push(
        ...splitByLines({
          filePath: params.filePath,
          language: params.language,
          content: gapContent,
          chunkType: 'class',
          symbolName: params.className,
          startLineOffset: cursorLine,
          options: params.options,
        }),
      );
    }
    cursorLine = gapEndLine + 1;
  };

  for (const methodNode of methodNodes) {
    const targetNode =
      methodNode.type === 'decorated_definition'
        ? (methodNode.childForFieldName('definition') ?? methodNode)
        : methodNode;
    const methodName = extractNameFromNode(targetNode);
    const qualifiedName =
      params.className && methodName
        ? `${params.className}.${methodName}`
        : (methodName ?? params.className);
    const { startLine, endLine } = getNodeLineRange(
      methodNode,
      params.lines.length,
    );

    if (startLine < cursorLine) {
      continue;
    }
    if (startLine > cursorLine) {
      flushClassGap(startLine - 1);
    }

    const methodContent = getLineSlice(params.lines, startLine, endLine);
    if (methodContent.trim().length > 0) {
      if (
        endLine - startLine + 1 <= maxLines &&
        methodContent.length <= maxChars
      ) {
        chunks.push({
          filePath: params.filePath,
          language: params.language,
          startLine,
          endLine,
          ...(qualifiedName ? { symbolName: qualifiedName } : {}),
          chunkType: 'function',
          content: methodContent,
        });
      } else {
        chunks.push(
          ...splitByLines({
            filePath: params.filePath,
            language: params.language,
            content: methodContent,
            chunkType: 'function',
            symbolName: qualifiedName,
            startLineOffset: startLine,
            options: params.options,
          }),
        );
      }
    }

    cursorLine = endLine + 1;
  }

  if (cursorLine <= outerRange.endLine) {
    flushClassGap(outerRange.endLine);
  }

  return chunks;
}

function mergeSymbolNames(
  first?: string,
  second?: string,
): string | undefined {
  const names = new Set<string>();
  for (const raw of [first, second]) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        names.add(trimmed);
      }
    }
  }
  if (names.size === 0) {
    return undefined;
  }
  return Array.from(names).join(', ');
}

export function mergeAdjacentSmallChunks(
  rawChunks: readonly ExtractedCodeChunk[],
  lines: readonly string[],
  options?: ChunkOptions,
): ExtractedCodeChunk[] {
  if (rawChunks.length <= 1) {
    return [...rawChunks];
  }

  const minLines = options?.minLinesPerChunk ?? DEFAULT_MIN_MERGE_LINES;
  const minChars = options?.minCharsPerChunk ?? DEFAULT_MIN_MERGE_CHARS;
  const maxMergeLines = options?.maxMergeLines ?? DEFAULT_MAX_MERGE_LINES;
  const maxMergeChars = options?.maxMergeChars ?? DEFAULT_MAX_MERGE_CHARS;

  const merged: ExtractedCodeChunk[] = [];
  let current = rawChunks[0]!;

  for (let i = 1; i < rawChunks.length; i++) {
    const next = rawChunks[i]!;
    const currentLines = current.endLine - current.startLine + 1;
    const nextLines = next.endLine - next.startLine + 1;

    const combinedStart = current.startLine;
    const combinedEnd = Math.max(current.endLine, next.endLine);
    const combinedLines = combinedEnd - combinedStart + 1;
    const combinedContent = getLineSlice(lines, combinedStart, combinedEnd);

    const hasSmallSide =
      currentLines < minLines ||
      current.content.length < minChars ||
      nextLines < minLines ||
      next.content.length < minChars;

    const fitsBudget =
      combinedLines <= maxMergeLines &&
      combinedContent.length <= maxMergeChars;

    if (hasSmallSide && fitsBudget) {
      const symbolName = mergeSymbolNames(current.symbolName, next.symbolName);
      current = {
        filePath: current.filePath,
        language: current.language,
        startLine: combinedStart,
        endLine: combinedEnd,
        ...(symbolName ? { symbolName } : {}),
        chunkType:
          current.chunkType === 'module' && next.chunkType !== 'module'
            ? next.chunkType
            : current.chunkType,
        content: combinedContent,
      };
    } else {
      merged.push(current);
      current = next;
    }
  }

  merged.push(current);
  return merged;
}

export function extractAstChunks(params: {
  filePath: string;
  language: string;
  content: string;
  options?: ChunkOptions;
}): ExtractedCodeChunk[] {
  if (params.content.trim().length === 0) {
    return [];
  }

  const maxLines = params.options?.maxLinesPerChunk ?? DEFAULT_MAX_LINES;
  const maxChars = params.options?.maxCharsPerChunk ?? DEFAULT_MAX_CHARS;

  const parser = createParser(params.language);
  if (!parser) {
    return splitByLines({
      filePath: params.filePath,
      language: params.language,
      content: params.content,
      chunkType: 'block',
      options: params.options,
    });
  }

  const tree = parser.parse(params.content);
  const lines = params.content.split(/\r?\n/);
  const rootChildren = tree.rootNode.namedChildren;

  if (rootChildren.length === 0) {
    return splitByLines({
      filePath: params.filePath,
      language: params.language,
      content: params.content,
      chunkType: 'module',
      options: params.options,
    });
  }

  const chunks: ExtractedCodeChunk[] = [];
  let cursorLine = 1;

  const flushGap = (gapEndLine: number): void => {
    if (gapEndLine < cursorLine) {
      return;
    }
    const gapContent = getLineSlice(lines, cursorLine, gapEndLine);
    if (gapContent.trim().length > 0) {
      chunks.push(
        ...splitByLines({
          filePath: params.filePath,
          language: params.language,
          content: gapContent,
          chunkType: 'module',
          startLineOffset: cursorLine,
          options: params.options,
        }),
      );
    }
    cursorLine = gapEndLine + 1;
  };

  for (const child of rootChildren) {
    const classified = classifyTopLevelNode(child);
    if (!classified) {
      continue;
    }

    const { startLine, endLine } = getNodeLineRange(child, lines.length);
    if (startLine < cursorLine) {
      continue;
    }

    if (startLine > cursorLine) {
      flushGap(startLine - 1);
    }

    const nodeContent = getLineSlice(lines, startLine, endLine);
    const nodeLineCount = endLine - startLine + 1;

    if (nodeContent.trim().length > 0) {
      if (nodeLineCount <= maxLines && nodeContent.length <= maxChars) {
        chunks.push({
          filePath: params.filePath,
          language: params.language,
          startLine,
          endLine,
          ...(classified.symbolName ? { symbolName: classified.symbolName } : {}),
          chunkType: classified.chunkType,
          content: nodeContent,
        });
      } else if (classified.chunkType === 'class') {
        chunks.push(
          ...extractLargeClassChunks({
            filePath: params.filePath,
            language: params.language,
            classNode: classified.innerNode,
            outerNode: child,
            className: classified.symbolName,
            lines,
            options: params.options,
          }),
        );
      } else {
        chunks.push(
          ...splitByLines({
            filePath: params.filePath,
            language: params.language,
            content: nodeContent,
            chunkType: classified.chunkType,
            symbolName: classified.symbolName,
            startLineOffset: startLine,
            options: params.options,
          }),
        );
      }
    }

    cursorLine = endLine + 1;
  }

  if (cursorLine <= lines.length) {
    flushGap(lines.length);
  }

  const shouldMerge = params.options?.mergeSmallChunks ?? true;
  if (!shouldMerge) {
    return chunks;
  }

  return mergeAdjacentSmallChunks(chunks, lines, params.options);
}
