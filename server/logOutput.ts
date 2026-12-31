const LOG_FORMATS = ["pretty", "json"] as const;
export type LogFormat = typeof LOG_FORMATS[number];

type Severity = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

export interface LogDestination {
  write(message: string): void;
  isTTY?: boolean;
}

interface LogRecord extends Record<string, unknown> {
  level: Severity;
  time: string;
  event?: string;
  msg?: string;
  requestId?: string;
  errorFrames?: string[];
  err?: Record<string, unknown> & { errorFrames?: string[] };
}

export function parseLogFormat(value: string | undefined): LogFormat | undefined {
  return value === undefined ? "pretty" : LOG_FORMATS.find((format) => format === value);
}

const levelColor: Record<Severity, number> = {
  trace: 90, debug: 34, info: 32, warn: 33, error: 31, fatal: 31
};

function colorEnabled(environment: NodeJS.ProcessEnv, destination: LogDestination): boolean {
  if (environment.NO_COLOR || environment.FORCE_COLOR === "0" || environment.FORCE_COLOR === "false") return false;
  return environment.FORCE_COLOR !== undefined || destination.isTTY === true;
}

function renderValue(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w./:@-]+$/.test(value) ? value : JSON.stringify(value);
}

function formatPretty(record: LogRecord, color: boolean): string {
  const { time, level, event, msg, requestId, errorFrames, err, ...fields } = record;
  const { errorFrames: nestedFrames, ...errorFields } = err && typeof err === "object" ? err : {};
  const severity = level.toUpperCase();
  const label = color ? `\u001b[${levelColor[level]}m${severity}\u001b[0m` : severity;
  const parts = [time, label, `[${event?.split(".", 1)[0] ?? "server"}]`];
  if (requestId) parts.push(`#${requestId}`);
  if (msg) parts.push(msg.replace(/[\r\n]/g, " "));
  for (const [key, value] of Object.entries({ event, ...fields, err: err && errorFields })) {
    const rendered = renderValue(value);
    if (rendered !== undefined) parts.push(`${key}=${rendered}`);
  }
  const frames = (errorFrames ?? nestedFrames)?.map((frame) => `    at ${frame}\n`).join("") ?? "";
  return `${parts.join(" ")}\n${frames}`;
}

export function createLogOutput(format: LogFormat, destination: LogDestination, environment = process.env) {
  const color = format === "pretty" && colorEnabled(environment, destination);
  return {
    write(record: LogRecord) {
      destination.write(format === "json" ? `${JSON.stringify(record)}\n` : formatPretty(record, color));
    },
    // Pino applies its serializers and redaction before the output receives a record.
    stream: format === "json" ? destination : {
      write(serialized: string) {
        destination.write(formatPretty(JSON.parse(serialized) as LogRecord, color));
      }
    }
  };
}
