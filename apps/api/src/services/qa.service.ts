import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import type { Redis } from 'ioredis';
import type { ChatSseEvent, Citation } from '@askrepo/shared';
import {
  addChatMessage,
  getRecentChatMessages,
  type ChatMessageRecord,
  type Pinecone,
  type RepoRecord,
} from '@askrepo/shared/db';
import { parseCitations } from './citations.js';
import {
  DEFAULT_MAX_READ_FILE_LINES,
  executeListFilesTool,
  executeReadFileTool,
} from './repo-tools.js';
import {
  retrieveRelevantChunks,
  type RankedCodeChunk,
} from './retrieval.js';

export interface RagRuntimeConfig {
  apiKey: string;
  pinecone: Pinecone;
  pineconeIndexName: string;
  chatModel: string;
  embeddingModel: string;
  thinkingBudget: number;
  topK: number;
  searchLimit: number;
  rrfK: number;
  maxToolRounds: number;
  historyLimit: number;
  maxReadFileLines: number;
}

export type GenerateContentStreamFn = (
  params: GenerateContentParameters,
) => Promise<AsyncIterable<GenerateContentResponse>>;

export type RetrieveChunksFn = (params: {
  apiKey: string;
  pinecone: Pinecone;
  pineconeIndexName: string;
  repoId: string;
  query: string;
  embeddingModel?: string;
  topK?: number;
  searchLimit?: number;
  rrfK?: number;
}) => Promise<RankedCodeChunk[]>;

export interface ChatStoreOps {
  getRecentChatMessages: typeof getRecentChatMessages;
  addChatMessage: typeof addChatMessage;
}

export function formatGeminiChatError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : JSON.stringify(err ?? '');
  const lower = raw.toLowerCase();

  if (
    raw.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return 'Gemini API rate limit reached. Please wait a moment and try again.';
  }

  if (
    raw.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded')
  ) {
    return 'Gemini is temporarily overloaded. Please try again in a few seconds.';
  }

  if (
    raw.includes('401') ||
    raw.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied')
  ) {
    return 'Gemini API authentication failed. Please check your GEMINI_API_KEY.';
  }

  const jsonStart = raw.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed: unknown = JSON.parse(raw.slice(jsonStart));
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        const inner =
          record['error'] && typeof record['error'] === 'object'
            ? (record['error'] as Record<string, unknown>)
            : record;
        if (typeof inner['message'] === 'string' && inner['message'].trim()) {
          return inner['message'].trim();
        }
      }
    } catch {
      // Ignore non-JSON suffix
    }
  }

  return raw.trim() || 'Failed to generate response.';
}

function buildReadFileDeclaration(maxReadFileLines: number): FunctionDeclaration {
  return {
    name: 'readFile',
    description:
      `Read lines from an indexed repository file stored in Pinecone. Returns up to ${maxReadFileLines} lines per call with 1-based line numbers so you can inspect imported helpers, types, or surrounding context not included in the initial chunks.`,
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: {
          type: Type.STRING,
          description:
            'Repository-relative POSIX file path (e.g., "src/index.ts").',
        },
        startLine: {
          type: Type.INTEGER,
          description: 'Optional 1-based starting line number (default: 1).',
        },
        endLine: {
          type: Type.INTEGER,
          description:
            `Optional 1-based ending line number (capped at ${maxReadFileLines} lines from startLine).`,
        },
      },
      required: ['filePath'],
    },
  };
}

const LIST_FILES_DECLARATION: FunctionDeclaration = {
  name: 'listFiles',
  description:
    'List indexed files in the repository, optionally filtered by a directory prefix, to explore project layout and locate relevant files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      directory: {
        type: Type.STRING,
        description:
          'Optional directory prefix (e.g., "apps/api/src"). Omit to list from repository root.',
      },
    },
  },
};

function buildSystemInstruction(repo: RepoRecord): string {
  return [
    `You are AskRepo, an expert software engineering assistant answering questions about the GitHub repository "${repo.owner}/${repo.name}" (${repo.repoUrl}, branch "${repo.defaultBranch}", commit ${repo.commitSha}).`,
    '',
    'STRICT GROUNDING, SPEED & CITATION RULES:',
    '1. Ground every code claim strictly in the provided repository code chunks and tool outputs (`readFile`, `listFiles`).',
    '2. NEVER fabricate or guess file paths, symbol names, endpoints, config keys, or behaviors not directly observed in the retrieved code or tool results.',
    '3. Answer directly from the provided top retrieved chunks whenever they are sufficient—do NOT call tools unnecessarily. For brief conversational greetings, respond naturally and concisely without fabricating code claims.',
    '4. If additional files are genuinely needed, batch multiple `readFile` / `listFiles` calls together in a single turn rather than making sequential one-by-one calls.',
    '5. Every line in retrieved chunks and `readFile` outputs is prefixed with its exact 1-based line number (e.g., `12 | env:`). You MUST cite ONLY the exact line numbers shown in those prefixes—NEVER estimate, guess, or count from 1.',
    '6. Every code claim MUST include clickable inline citations formatted strictly as `[filePath:L<startLine>-L<endLine>]` (or `[filePath:L<line>]` for a single line).',
    '7. If something cannot be verified from the repository, explicitly state what is missing.',
  ].join('\n');
}

export function formatNumberedCodeLines(
  content: string,
  startLine: number,
): string {
  const lines = content.split(/\r?\n/);
  const maxLineNumWidth = String(startLine + lines.length - 1).length;
  return lines
    .map((line, index) => {
      const lineNum = String(startLine + index).padStart(maxLineNumWidth, ' ');
      return `${lineNum} | ${line}`;
    })
    .join('\n');
}

function formatRetrievedChunksContext(
  chunks: readonly RankedCodeChunk[],
  repo: RepoRecord,
): string {
  if (chunks.length === 0) {
    return `Repository: ${repo.owner}/${repo.name} (${repo.totalFiles} indexed files).\nNo initial chunks matched; use listFiles and readFile if codebase inspection is needed.`;
  }

  const formattedChunks = chunks
    .map((chunk, index) => {
      const symbolInfo = chunk.symbolName ? ` | Symbol: ${chunk.symbolName}` : '';
      const numberedContent = formatNumberedCodeLines(
        chunk.content,
        chunk.startLine,
      );
      return [
        `### Context ${index + 1}: [${chunk.filePath}:L${chunk.startLine}-L${chunk.endLine}] (${chunk.chunkType}${symbolInfo})`,
        `\`\`\`${chunk.language}`,
        numberedContent,
        '```',
      ].join('\n');
    })
    .join('\n\n');

  return [
    `Repository: ${repo.owner}/${repo.name} (${repo.totalFiles} files, ${repo.totalChunks} chunks).`,
    'Top retrieved code chunks (hybrid vector + keyword search):',
    '',
    formattedChunks,
  ].join('\n');
}

export type SseEventEmitter = (event: ChatSseEvent) => void;

export async function streamRepoChatAnswer(params: {
  config: RagRuntimeConfig;
  redis: Redis;
  userId: string;
  repo: RepoRecord;
  sessionId: string;
  userMessage: string;
  emit: SseEventEmitter;
  abortSignal?: AbortSignal;
  generateContentStream?: GenerateContentStreamFn;
  retrieveChunks?: RetrieveChunksFn;
  chatStore?: ChatStoreOps;
}): Promise<{ messageId: string; content: string; citations: Citation[] }> {
  const { config, redis, userId, repo, sessionId, userMessage, emit, abortSignal } = params;
  const repoId = repo.id;

  const retrieve = params.retrieveChunks ?? retrieveRelevantChunks;
  const chatOps: ChatStoreOps = params.chatStore ?? {
    getRecentChatMessages,
    addChatMessage,
  };
  const ai = params.generateContentStream
    ? null
    : new GoogleGenAI({ apiKey: config.apiKey });
  const generateStream: GenerateContentStreamFn =
    params.generateContentStream ??
    ((streamParams) => ai!.models.generateContentStream(streamParams));

  const [recentMessages, retrievedChunks] = await Promise.all([
    config.historyLimit > 0
      ? chatOps.getRecentChatMessages(redis, userId, repoId, sessionId, config.historyLimit)
      : Promise.resolve<ChatMessageRecord[]>([]),
    retrieve({
      apiKey: config.apiKey,
      pinecone: config.pinecone,
      pineconeIndexName: config.pineconeIndexName,
      embeddingModel: config.embeddingModel,
      repoId,
      query: userMessage,
      topK: config.topK,
      searchLimit: config.searchLimit,
      rrfK: config.rrfK,
    }),
  ]);

  await chatOps.addChatMessage(redis, {
    userId,
    repoId,
    sessionId,
    role: 'user',
    content: userMessage,
    citations: [],
    createdAt: new Date(),
  });

  const historyContents: Content[] = recentMessages.map((msg) => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.content }],
  }));

  const currentPrompt = [
    formatRetrievedChunksContext(retrievedChunks, repo),
    '',
    `User Question: ${userMessage}`,
  ].join('\n');

  const contents: Content[] = [
    ...historyContents,
    {
      role: 'user',
      parts: [{ text: currentPrompt }],
    },
  ];

  const systemInstruction = buildSystemInstruction(repo);
  const maxReadFileLines = config.maxReadFileLines ?? DEFAULT_MAX_READ_FILE_LINES;
  const readFileDeclaration = buildReadFileDeclaration(maxReadFileLines);

  let fullAssistantText = '';

  for (let round = 0; round <= config.maxToolRounds; round++) {
    if (abortSignal?.aborted) {
      throw new Error('Client disconnected');
    }

    const allowTools = round < config.maxToolRounds;
    const responseStream = await generateStream({
      model: config.chatModel,
      contents,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingBudget: config.thinkingBudget },
        ...(allowTools
          ? {
              tools: [
                {
                  functionDeclarations: [
                    readFileDeclaration,
                    LIST_FILES_DECLARATION,
                  ],
                },
              ],
            }
          : {}),
        ...(abortSignal ? { abortSignal } : {}),
      },
    });

    let roundText = '';
    const functionCallParts: Part[] = [];

    for await (const chunk of responseStream) {
      if (abortSignal?.aborted) {
        throw new Error('Client disconnected');
      }

      const deltaText = chunk.text;
      if (deltaText) {
        roundText += deltaText;
        fullAssistantText += deltaText;
        emit({
          type: 'token',
          sessionId,
          token: deltaText,
        });
      }

      const candidateParts = chunk.candidates?.[0]?.content?.parts;
      if (candidateParts) {
        for (const part of candidateParts) {
          if (part.functionCall) {
            functionCallParts.push(part);
          }
        }
      }
    }

    if (!allowTools || functionCallParts.length === 0) {
      break;
    }

    const modelParts: Part[] = [
      ...(roundText.length > 0 ? [{ text: roundText }] : []),
      ...functionCallParts,
    ];
    contents.push({
      role: 'model',
      parts: modelParts,
    });

    const executableCalls = functionCallParts
      .map((part) => part.functionCall)
      .filter((fnCall): fnCall is NonNullable<Part['functionCall']> =>
        Boolean(fnCall?.name),
      );

    for (const fnCall of executableCalls) {
      const toolName = fnCall.name === 'readFile' ? 'readFile' : 'listFiles';
      emit({
        type: 'tool_call',
        sessionId,
        toolName,
        args: (fnCall.args ?? {}) as Record<string, unknown>,
        status: 'started',
      });
    }

    const functionResponseParts: Part[] = await Promise.all(
      executableCalls.map(async (fnCall) => {
        const args = (fnCall.args ?? {}) as Record<string, unknown>;
        const toolName = fnCall.name === 'readFile' ? 'readFile' : 'listFiles';

        let toolOutput: Record<string, unknown>;
        if (fnCall.name === 'readFile') {
          toolOutput = await executeReadFileTool(
            config.pinecone,
            config.pineconeIndexName,
            repoId,
            repo.fileTree,
            args,
            maxReadFileLines,
          );
        } else if (fnCall.name === 'listFiles') {
          toolOutput = executeListFilesTool(repo.fileTree, args);
        } else {
          toolOutput = { error: `Unknown tool: ${fnCall.name}` };
        }

        emit({
          type: 'tool_call',
          sessionId,
          toolName,
          args,
          status: 'completed',
        });

        return {
          functionResponse: {
            ...(fnCall.id ? { id: fnCall.id } : {}),
            name: fnCall.name,
            response: { output: toolOutput },
          },
        };
      }),
    );

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });

    if (round === config.maxToolRounds - 1) {
      contents.push({
        role: 'user',
        parts: [
          {
            text: 'You have reached the tool call limit. Synthesize your final grounded answer now with inline [filePath:L<startLine>-L<endLine>] citations based strictly on the gathered code.',
          },
        ],
      });
    }
  }

  const citations = parseCitations(fullAssistantText);

  emit({
    type: 'citation',
    sessionId,
    citations,
  });

  const savedAssistant = await chatOps.addChatMessage(redis, {
    userId,
    repoId,
    sessionId,
    role: 'assistant',
    content: fullAssistantText,
    citations,
    createdAt: new Date(),
  });

  const messageId = savedAssistant.id;

  emit({
    type: 'done',
    sessionId,
    messageId,
    content: fullAssistantText,
    citations,
  });

  return {
    messageId,
    content: fullAssistantText,
    citations,
  };
}

export async function runChatSseWithGuaranteedTermination(params: {
  sessionId: string;
  emit: SseEventEmitter;
  isClientClosed: () => boolean;
  endStream: () => void;
  run: (safeEmit: SseEventEmitter) => Promise<void>;
}): Promise<void> {
  let doneEmitted = false;

  const safeEmit: SseEventEmitter = (event) => {
    if (params.isClientClosed()) {
      return;
    }
    if (event.type === 'done') {
      doneEmitted = true;
    }
    params.emit(event);
  };

  try {
    await params.run(safeEmit);
  } catch (err) {
    if (!params.isClientClosed()) {
      safeEmit({
        type: 'error',
        sessionId: params.sessionId,
        error: formatGeminiChatError(err),
      });
    }
  } finally {
    if (!params.isClientClosed()) {
      if (!doneEmitted) {
        safeEmit({
          type: 'done',
          sessionId: params.sessionId,
          messageId: `err-${Date.now()}`,
          content: '',
          citations: [],
        });
      }
      params.endStream();
    }
  }
}
