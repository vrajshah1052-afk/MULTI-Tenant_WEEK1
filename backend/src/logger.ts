import pino from "pino";

export function createLogger(level: string = process.env.LOG_LEVEL ?? "info") {
  return pino({
    level: process.env.NODE_ENV === "test" && !process.env.LOG_LEVEL ? "silent" : level,
    base: { service: "flowcraft-api" },
    redact: {
      paths: [
        "req.headers.authorization",
        'req.headers["x-api-key"]',
        "plaintextKey",
        "keyHash",
      ],
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type Logger = ReturnType<typeof createLogger>;
