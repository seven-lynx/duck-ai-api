import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

function readPackageVersion(packagePath: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(packagePath, "utf8"))
    if (
      typeof parsed !== "object"
      || parsed === null
      || Array.isArray(parsed)
    ) {
      return undefined
    }
    const version = (parsed as Record<string, unknown>).version
    return typeof version === "string" && version !== "" ? version : undefined
  } catch {
    return undefined
  }
}

export function readVersion(
  startDir = path.dirname(fileURLToPath(import.meta.url)),
): string {
  let dir = startDir
  while (true) {
    const packagePath = path.join(dir, "package.json")
    if (existsSync(packagePath)) {
      const version = readPackageVersion(packagePath)
      if (version !== undefined) return version
    }
    const parent = path.dirname(dir)
    if (parent === dir) return "0.0.0"
    dir = parent
  }
}

export const VERSION = readVersion()
