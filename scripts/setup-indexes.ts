import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  EMBEDDING_DIMENSIONS,
  SetupIndexesEnvSchema,
  VECTOR_INDEX_NAME,
  validateEnv,
} from '@askrepo/shared';
import {
  ChatMessageModel,
  CodeChunkModel,
  RepoModel,
  connectToMongo,
  disconnectFromMongo,
  mongoose,
  pingMongo,
} from '@askrepo/shared/db';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function ensureCollectionExists(collectionName: string): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB database handle is not initialized');
  }
  const existing = await db
    .listCollections({ name: collectionName }, { nameOnly: true })
    .toArray();
  if (existing.length === 0) {
    await db.createCollection(collectionName);
    console.log(`[setup-indexes] created collection "${collectionName}"`);
  }
}

async function withMongotRetry<T>(
  operation: () => Promise<T>,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isBooting =
        msg.includes('gRPC') ||
        msg.includes('CallbackCanceled') ||
        msg.includes('SearchNotEnabled') ||
        msg.includes('not yet ready');

      if (!isBooting || Date.now() >= deadline) {
        throw err;
      }

      console.log('[setup-indexes] waiting for Atlas Search (mongot) to initialize...');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

async function setupVectorSearchIndex(): Promise<void> {
  const collection = CodeChunkModel.collection;

  const vectorIndexDefinition = {
    fields: [
      {
        type: 'vector',
        path: 'embedding',
        numDimensions: EMBEDDING_DIMENSIONS,
        similarity: 'cosine',
      },
      {
        type: 'filter',
        path: 'repoId',
      },
    ],
  };

  const existingIndexes = await withMongotRetry(() =>
    collection.listSearchIndexes(VECTOR_INDEX_NAME).toArray(),
  );

  if (existingIndexes.length > 0) {
    await withMongotRetry(() =>
      collection.updateSearchIndex(VECTOR_INDEX_NAME, vectorIndexDefinition),
    );
    console.log(
      `[setup-indexes] updated vector search index "${VECTOR_INDEX_NAME}"`,
    );
  } else {
    await withMongotRetry(() =>
      collection.createSearchIndex({
        name: VECTOR_INDEX_NAME,
        type: 'vectorSearch',
        definition: vectorIndexDefinition,
      }),
    );
    console.log(
      `[setup-indexes] created vector search index "${VECTOR_INDEX_NAME}"`,
    );
  }

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const indexes = await collection
      .listSearchIndexes(VECTOR_INDEX_NAME)
      .toArray();
    const indexInfo = indexes[0] as
      | { status?: string; queryable?: boolean }
      | undefined;

    if (indexInfo?.queryable || indexInfo?.status === 'READY') {
      console.log(
        `[setup-indexes] vector index "${VECTOR_INDEX_NAME}" is READY`,
      );
      return;
    }

    if (indexInfo?.status === 'FAILED') {
      throw new Error(
        `Vector search index "${VECTOR_INDEX_NAME}" entered FAILED state`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  console.log(
    `[setup-indexes] vector index "${VECTOR_INDEX_NAME}" registered (still building in background)`,
  );
}

async function main(): Promise<void> {
  const env = validateEnv(SetupIndexesEnvSchema);

  await connectToMongo(env.MONGODB_URI);
  const health = await pingMongo();
  if (health.status !== 'up') {
    throw new Error(`MongoDB health check failed: ${health.error ?? 'unknown'}`);
  }
  console.log(
    `[setup-indexes] verified MongoDB connectivity (${health.latencyMs ?? 0} ms)`,
  );

  await ensureCollectionExists(RepoModel.collection.collectionName);
  await ensureCollectionExists(CodeChunkModel.collection.collectionName);
  await ensureCollectionExists(ChatMessageModel.collection.collectionName);

  await Promise.all([
    RepoModel.createIndexes(),
    CodeChunkModel.createIndexes(),
    ChatMessageModel.createIndexes(),
  ]);
  console.log('[setup-indexes] verified standard and text indexes across collections');

  await setupVectorSearchIndex();
}

main()
  .catch((err) => {
    console.error('[setup-indexes] failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectFromMongo();
  });
