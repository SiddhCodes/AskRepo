import { describe, expect, it, vi } from 'vitest';
import type { GenerateContentResponse } from '@google/genai';
import {
  ApiEnvSchema,
  validateEnv,
  type ChatSseEvent,
} from '@askrepo/shared';
import {
  ChatMessageModel,
  mongoose,
  type IRepoDocument,
} from '@askrepo/shared/db';
import {
  formatGeminiChatError,
  formatNumberedCodeLines,
  runChatSseWithGuaranteedTermination,
  streamRepoChatAnswer,
  type RagRuntimeConfig,
} from '../qa.service.js';

function makeTestRagConfig(overrides?: Partial<RagRuntimeConfig>): RagRuntimeConfig {
  const env = validateEnv(ApiEnvSchema, {
    MONGODB_URI: 'mongodb://localhost:27019/askrepo?directConnection=true',
    REDIS_URL: 'redis://localhost:6381',
    GEMINI_API_KEY: 'test-gemini-key',
  });

  return {
    apiKey: env.GEMINI_API_KEY,
    chatModel: env.GEMINI_CHAT_MODEL,
    embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    thinkingBudget: env.GEMINI_THINKING_BUDGET,
    topK: env.RAG_TOP_K,
    searchLimit: env.RAG_SEARCH_LIMIT,
    numCandidates: env.RAG_VECTOR_NUM_CANDIDATES,
    rrfK: env.RAG_RRF_K,
    maxToolRounds: env.RAG_MAX_TOOL_ROUNDS,
    historyLimit: env.RAG_HISTORY_LIMIT,
    maxReadFileLines: env.RAG_MAX_READ_FILE_LINES,
    ...overrides,
  };
}

describe('qa.service', () => {
  it('prefixes retrieved code lines with exact 1-based line numbers', () => {
    const numbered = formatNumberedCodeLines('jobs:\n  build:\n    env:', 8);
    expect(numbered).toBe(' 8 | jobs:\n 9 |   build:\n10 |     env:');
  });

  it('routes every prompt (including greetings) through live Gemini stream with env config and terminates with done', async () => {
    const fakeRepoId = new mongoose.Types.ObjectId();
    const fakeUserMsgId = new mongoose.Types.ObjectId();
    const fakeAssistantMsgId = new mongoose.Types.ObjectId();

    const findChain = {
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    };
    const findSpy = vi
      .spyOn(ChatMessageModel, 'find')
      .mockReturnValue(findChain as never);
    const createSpy = vi
      .spyOn(ChatMessageModel, 'create')
      .mockResolvedValueOnce({ _id: fakeUserMsgId } as never)
      .mockResolvedValueOnce({ _id: fakeAssistantMsgId } as never);

    const fakeRepo = {
      _id: fakeRepoId,
      owner: 'honojs',
      name: 'hono',
      repoUrl: 'https://github.com/honojs/hono',
      defaultBranch: 'main',
      commitSha: 'abcdef123456',
      status: 'READY',
      fileTree: [{ path: 'src/index.ts', size: 120, language: 'typescript' }],
      totalFiles: 42,
      totalChunks: 120,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as IRepoDocument;

    const retrieveSpy = vi.fn().mockResolvedValue([
      {
        id: 'chunk-1',
        repoId: fakeRepoId.toString(),
        filePath: 'src/index.ts',
        language: 'typescript',
        startLine: 1,
        endLine: 2,
        chunkType: 'module',
        content: 'export const app = new Hono();',
        rrfScore: 0.03,
      },
    ]);

    const generateStreamSpy = vi.fn().mockImplementation(async () => {
      async function* streamChunks(): AsyncIterable<GenerateContentResponse> {
        yield { text: 'Hello! ' } as GenerateContentResponse;
        yield {
          text: 'Entry point is [src/index.ts:L1-L2].',
        } as GenerateContentResponse;
      }
      return streamChunks();
    });

    const config = makeTestRagConfig({
      chatModel: 'gemini-2.5-flash',
      thinkingBudget: 0,
      topK: 10,
      maxToolRounds: 2,
    });

    const events: ChatSseEvent[] = [];

    try {
      const result = await streamRepoChatAnswer({
        config,
        repo: fakeRepo,
        sessionId: 'sess-live',
        userMessage: 'hello!',
        emit: (e) => events.push(e),
        retrieveChunks: retrieveSpy,
        generateContentStream: generateStreamSpy,
      });

      expect(retrieveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          embeddingModel: config.embeddingModel,
          topK: 10,
          query: 'hello!',
        }),
      );
      expect(generateStreamSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gemini-2.5-flash',
          config: expect.objectContaining({
            thinkingConfig: { thinkingBudget: 0 },
          }),
        }),
      );
      expect(createSpy).toHaveBeenCalledTimes(2);
      expect(events.map((e) => e.type)).toEqual([
        'token',
        'token',
        'citation',
        'done',
      ]);
      expect(result.content).toBe('Hello! Entry point is [src/index.ts:L1-L2].');
      expect(result.citations).toEqual([
        { filePath: 'src/index.ts', startLine: 1, endLine: 2 },
      ]);
    } finally {
      findSpy.mockRestore();
      createSpy.mockRestore();
    }
  });

  it('formats 429 and 503 Gemini errors cleanly', () => {
    expect(
      formatGeminiChatError(
        new Error(
          '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded"}}',
        ),
      ),
    ).toBe('Gemini API rate limit reached. Please wait a moment and try again.');

    expect(
      formatGeminiChatError(new Error('503 Service Unavailable')),
    ).toBe(
      'Gemini is temporarily overloaded. Please try again in a few seconds.',
    );
  });

  it('guarantees error + done SSE termination when streaming throws', async () => {
    const events: ChatSseEvent[] = [];
    let ended = false;

    await runChatSseWithGuaranteedTermination({
      sessionId: 'sess-err',
      emit: (e) => events.push(e),
      isClientClosed: () => false,
      endStream: () => {
        ended = true;
      },
      run: async () => {
        throw new Error(
          '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded"}}',
        );
      },
    });

    expect(ended).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['error', 'done']);
    expect(events[0]).toMatchObject({
      type: 'error',
      sessionId: 'sess-err',
      error: 'Gemini API rate limit reached. Please wait a moment and try again.',
    });
    expect(events[1]).toMatchObject({
      type: 'done',
      sessionId: 'sess-err',
      content: '',
      citations: [],
    });
  });

  it('does not emit duplicate done event on normal completion', async () => {
    const events: ChatSseEvent[] = [];
    let ended = false;

    await runChatSseWithGuaranteedTermination({
      sessionId: 'sess-ok',
      emit: (e) => events.push(e),
      isClientClosed: () => false,
      endStream: () => {
        ended = true;
      },
      run: async (safeEmit) => {
        safeEmit({ type: 'token', sessionId: 'sess-ok', token: 'Answer' });
        safeEmit({
          type: 'done',
          sessionId: 'sess-ok',
          messageId: 'msg-1',
          content: 'Answer',
          citations: [],
        });
      },
    });

    expect(ended).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['token', 'done']);
  });
});
