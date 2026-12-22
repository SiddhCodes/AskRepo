import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ApiEnvSchema, validateEnv, type ApiEnv } from '@askrepo/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appEnvPath = path.resolve(__dirname, '../../.env');
const rootEnvPath = path.resolve(__dirname, '../../../../.env');

dotenv.config({ path: appEnvPath });
dotenv.config({ path: rootEnvPath });

export const env: ApiEnv = validateEnv(ApiEnvSchema, {
  ...process.env,
  API_PORT: process.env.API_PORT ?? process.env.PORT,
});
