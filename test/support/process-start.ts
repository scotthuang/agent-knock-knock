import { execFileSync } from "node:child_process";

export function utcProcessStart(pid: number): string {
  return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" }
  }).trim().replace(/\s+/gu, " ");
}
