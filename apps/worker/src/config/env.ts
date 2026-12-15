import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { WorkerEnvSchema, validateEnv, type WorkerEnv } from '@askrepo/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appEnvPath = path.resolve(__dirname, '../../.env');
const rootEnvPath = path.resolve(__dirname, '../../../../.env');

dotenv.config({ path: appEnvPath });
dotenv.config({ path: rootEnvPath });

export const env: WorkerEnv = validateEnv(WorkerEnvSchema);
