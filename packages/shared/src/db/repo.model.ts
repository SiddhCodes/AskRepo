import mongoose, { Schema, type Model, type Types } from 'mongoose';
import { REPO_STATUSES } from '../constants.js';
import type { FileTreeEntry, RepoStatus } from '../schemas.js';

export interface IRepo {
  owner: string;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  commitSha: string;
  status: RepoStatus;
  errorMessage?: string;
  fileTree: FileTreeEntry[];
  totalFiles: number;
  totalChunks: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface IRepoDocument extends IRepo {
  _id: Types.ObjectId;
}

const fileTreeEntrySchema = new Schema<FileTreeEntry>(
  {
    path: { type: String, required: true },
    size: { type: Number, required: true, min: 0 },
    language: { type: String, required: true },
  },
  { _id: false },
);

const repoSchema = new Schema<IRepo>(
  {
    owner: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    repoUrl: { type: String, required: true, trim: true },
    defaultBranch: { type: String, required: true, trim: true },
    commitSha: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: REPO_STATUSES,
      required: true,
      default: 'QUEUED',
      index: true,
    },
    errorMessage: { type: String, required: false },
    fileTree: { type: [fileTreeEntrySchema], required: true, default: [] },
    totalFiles: { type: Number, required: true, default: 0, min: 0 },
    totalChunks: { type: Number, required: true, default: 0, min: 0 },
  },
  {
    timestamps: true,
    collection: 'repos',
  },
);

repoSchema.index({ repoUrl: 1, commitSha: 1 }, { unique: true });

export const RepoModel: Model<IRepo> =
  (mongoose.models['Repo'] as Model<IRepo> | undefined) ??
  mongoose.model<IRepo>('Repo', repoSchema);
