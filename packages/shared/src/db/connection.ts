import mongoose from 'mongoose';
import type { ServiceHealth } from '../schemas.js';

export async function connectToMongo(uri: string): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }
  return mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
  });
}

export async function disconnectFromMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export async function pingMongo(): Promise<ServiceHealth> {
  const startedAt = performance.now();
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return {
        status: 'down',
        error: 'MongoDB connection is not active',
      };
    }
    await mongoose.connection.db.admin().command({ ping: 1 });
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : 'Unknown MongoDB ping error',
    };
  }
}
