import mongoose, { Schema, type Model, type Types } from 'mongoose';
import { CHAT_ROLES } from '../constants.js';
import type { ChatRole, Citation } from '../schemas.js';

export interface IChatMessage {
  repoId: Types.ObjectId;
  sessionId: string;
  role: ChatRole;
  content: string;
  citations: Citation[];
  createdAt: Date;
}

export interface IChatMessageDocument extends IChatMessage {
  _id: Types.ObjectId;
}

const citationSchema = new Schema<Citation>(
  {
    filePath: { type: String, required: true },
    startLine: { type: Number, required: true, min: 1 },
    endLine: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const chatMessageSchema = new Schema<IChatMessage>(
  {
    repoId: {
      type: Schema.Types.ObjectId,
      ref: 'Repo',
      required: true,
      index: true,
    },
    sessionId: {
      type: String,
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: CHAT_ROLES,
      required: true,
    },
    content: { type: String, required: true },
    citations: { type: [citationSchema], required: true, default: [] },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  {
    timestamps: false,
    collection: 'chat_messages',
  },
);

chatMessageSchema.index({ repoId: 1, sessionId: 1, createdAt: 1 });

export const ChatMessageModel: Model<IChatMessage> =
  (mongoose.models['ChatMessage'] as Model<IChatMessage> | undefined) ??
  mongoose.model<IChatMessage>('ChatMessage', chatMessageSchema);
