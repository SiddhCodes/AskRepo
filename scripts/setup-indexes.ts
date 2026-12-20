import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  SetupIndexesEnvSchema,
  validateEnv,
} from '@askrepo/shared';
import {
  createPineconeClient,
  ensurePineconeIndex,
  getPineconeIndexCapability,
  pingPinecone,
} from '@askrepo/shared/db';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function main(): Promise<void> {
  const env = validateEnv(SetupIndexesEnvSchema);
  const pinecone = createPineconeClient(env.PINECONE_API_KEY);

  const outcome = await ensurePineconeIndex({
    client: pinecone,
    indexName: env.PINECONE_INDEX_NAME,
    cloud: env.PINECONE_CLOUD,
    region: env.PINECONE_REGION,
  });

  console.log(
    `[setup-indexes] Pinecone index "${env.PINECONE_INDEX_NAME}" ${
      outcome === 'created'
        ? `created on ${env.PINECONE_CLOUD}/${env.PINECONE_REGION}`
        : 'already exists'
    }`,
  );

  const [capability, health] = await Promise.all([
    getPineconeIndexCapability(pinecone, env.PINECONE_INDEX_NAME),
    pingPinecone(pinecone, env.PINECONE_INDEX_NAME),
  ]);

  if (health.status !== 'up') {
    throw new Error(`Pinecone health check failed: ${health.error ?? 'unknown'}`);
  }

  console.log(
    `[setup-indexes] verified Pinecone connectivity (${health.latencyMs ?? 0} ms, metric=${capability.metric}, sparse=${capability.supportsSparse})`,
  );

  if (capability.metric !== 'dotproduct' || !capability.supportsSparse) {
    console.warn(
      `[setup-indexes] warning: index "${env.PINECONE_INDEX_NAME}" does not have dotproduct + sparse enabled; hybrid keyword search will fall back to dense-only.`,
    );
  }
}

main().catch((err) => {
  console.error('[setup-indexes] failed:', err);
  process.exitCode = 1;
});
