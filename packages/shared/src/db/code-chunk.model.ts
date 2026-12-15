import mongoose, { Schema, type Model, type Types } from 'mongoose';
import {
  CHUNK_TYPES,
  EMBEDDING_DIMENSIONS,
  TEXT_INDEX_NAME,
} from '../constants.js';
import type { ChunkType } from '../schemas.js';

export interface ICodeChunk {
  repoId: Types.ObjectId;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
  embedding: number[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ICodeChunkDocument extends ICodeChunk {
  _id: Types.ObjectId;
}

const codeChunkSchema = new Schema<ICodeChunk>(
  {
    repoId: {
      type: Schema.Types.ObjectId,
      ref: 'Repo',
      required: true,
      index: true,
    },
    filePath: { type: String, required: true },
    language: { type: String, required: true },
    startLine: { type: Number, required: true, min: 1 },
    endLine: { type: Number, required: true, min: 1 },
    symbolName: { type: String, required: false },
    chunkType: {
      type: String,
      enum: CHUNK_TYPES,
      required: true,
    },
    content: { type: String, required: true },
    embedding: {
      type: [Number],
      required: true,
      validate: {
        validator: (value: number[]) =>
          Array.isArray(value) && value.length === EMBEDDING_DIMENSIONS,
        message: `embedding must contain exactly ${EMBEDDING_DIMENSIONS} dimensions`,
      },
    },
  },
  {
    timestamps: true,
    collection: 'code_chunks',
  },
);

codeChunkSchema.index({ repoId: 1, filePath: 1, startLine: 1 });

codeChunkSchema.index(
  {
    content: 'text',
    filePath: 'text',
    symbolName: 'text',
  },
  {
    name: TEXT_INDEX_NAME,
    default_language: 'none',
    language_override: 'textSearchLanguage',
    weights: {
      symbolName: 10,
      filePath: 5,
      content: 1,
    },
  },
);

export const CodeChunkModel: Model<ICodeChunk> =
  (mongoose.models['CodeChunk'] as Model<ICodeChunk> | undefined) ??
  mongoose.model<ICodeChunk>('CodeChunk', codeChunkSchema);
