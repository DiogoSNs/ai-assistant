import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;

export const AssistantStateSchema = z.enum([
  "sleeping",
  "standby",
  "listening",
  "thinking",
  "speaking",
  "error",
]);
export type AssistantState = z.infer<typeof AssistantStateSchema>;

export const AssistantActivitySchema = z.enum([
  "searching_web",
  "reading_email",
  "checking_calendar",
  "smart_home",
]);
export type AssistantActivity = z.infer<typeof AssistantActivitySchema>;

export const AssistantMoodSchema = z.enum([
  "neutral",
  "happy",
  "curious",
  "focused",
  "surprised",
  "confused",
  "sad",
  "tired",
]);
export type AssistantMood = z.infer<typeof AssistantMoodSchema>;

export const ClientTypeSchema = z.enum(["simulator", "esp32", "cli"]);
export type ClientType = z.infer<typeof ClientTypeSchema>;

// --- Client -> Server Messages ---

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    deviceId: z.string().min(1),
    clientType: ClientTypeSchema,
    protocolVersion: z.literal(PROTOCOL_VERSION),
  }),
  z.object({
    type: z.literal("ping"),
    ts: z.number().optional(),
  }),
  z.object({
    type: z.literal("wake"),
  }),
  z.object({
    type: z.literal("sleep"),
    reason: z.enum(["user_command", "idle_timeout", "manual"]).optional(),
  }),
  z.object({
    type: z.literal("wake_word"),
    keyword: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("listen_stop"),
    reason: z.enum(["speech_end", "follow_up_timeout", "manual"]).optional(),
  }),
  z.object({
    type: z.literal("user_text"),
    text: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal("interrupt"),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// --- Server -> Client Messages ---

export const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    sessionId: z.string(),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    state: AssistantStateSchema,
    mood: AssistantMoodSchema,
    config: z.object({
      followUpWindowMs: z.number().int().positive(),
      standbyTimeoutMs: z.number().int().positive(),
    }),
  }),
  z.object({
    type: z.literal("pong"),
    ts: z.number().optional(),
    serverTs: z.number(),
  }),
  z.object({
    type: z.literal("state"),
    state: AssistantStateSchema,
    mood: AssistantMoodSchema,
    activity: AssistantActivitySchema.optional(),
    followUp: z.boolean().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("assistant_text"),
    text: z.string(),
    mood: AssistantMoodSchema,
    activity: AssistantActivitySchema.optional(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
