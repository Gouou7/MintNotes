import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const loggingKeys = ["LOG_LEVEL", "LOG_FORMAT"];
if (loggingKeys.some((key) => process.env[key] === undefined)) {
  try {
    // Docker settings in the same file stay scoped to Compose.
    const config = parseEnv(readFileSync(".env", "utf8"));
    for (const key of loggingKeys) {
      if (process.env[key] === undefined && config[key] !== undefined) process.env[key] = config[key];
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
