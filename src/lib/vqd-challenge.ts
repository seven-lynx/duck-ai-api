import { createHash } from "node:crypto"
import vm from "node:vm"

import { BROWSER_USER_AGENT } from "./headers"

/**
 * The current upstream answers GET /status with an x-vqd-hash-1 header whose
 * value is base64 of an async JavaScript challenge. The challenge inspects a
 * browser-shaped DOM and returns an object with client_hashes. The duck.ai
 * frontend evaluates it in an iframe, SHA-256 hashes each client_hash string,
 * adds meta fields, and sends base64(JSON.stringify(result)) as the
 * x-vqd-hash-1 header on POST /chat.
 *
 * This module evaluates the challenge in an isolated node:vm context with a
 * minimal DOM shim and produces the same header value without a browser.
 */

const CHALLENGE_MARKER = "client_hashes"
const CSP_CONTENT = "default-src 'none'; script-src 'unsafe-inline';"
const IFRAME_SANDBOX = "allow-scripts allow-same-origin"
const MAX_FRAMES = 5

// Chromium normalizes these malformed fragments when assigned to innerHTML.
// The challenge multiplies the serialized length by the descendant count.
const INNER_HTML_CASES = new Map<string, { html: string; count: number }>([
  [
    "<p><div></p><p></div",
    { html: "<p></p><div><p></p><p></p></div>", count: 4 },
  ],
  [
    "<li><div></li><li></div",
    { html: "<li><div></div></li><li></li>", count: 3 },
  ],
  [
    "<div><div></div><div></div",
    { html: "<div><div></div><div></div></div>", count: 3 },
  ],
  ["<br><div></br><br></div", { html: "<br><div><br><br></div>", count: 4 }],
])

export interface SolveVqdChallengeOptions {
  /** Origin reported in meta.origin, for example https://duck.ai. */
  origin: string
  now?: () => number
}

export function isVqdChallengeToken(token: string): boolean {
  if (token.trim() === "") return false
  let decoded: string
  try {
    decoded = Buffer.from(token, "base64").toString("utf8")
  } catch {
    return false
  }
  return (
    decoded.includes(CHALLENGE_MARKER) && decoded.includes("async function")
  )
}

class Element {
  tagName = ""
  style: Record<string, string> = {}
  textContent = ""
  sandbox = ""
  offsetWidth = 10
  offsetHeight = 16
  scrollHeight = 16
  clientWidth = 10
  clientHeight = 16
  contentWindow: unknown = undefined
  contentDocument: unknown = undefined
  srcdoc = ""
  private innerHtml = ""
  private childCount = 0

  get innerHTML(): string {
    return this.innerHtml
  }

  set innerHTML(value: string) {
    const text = String(value)
    const known = INNER_HTML_CASES.get(text)
    if (known !== undefined) {
      this.innerHtml = known.html
      this.childCount = known.count
      return
    }
    this.innerHtml = text
    this.childCount = (text.match(/<[a-z][^>]*>/gi) ?? []).length || 1
  }

  getAttribute(name: string): string | null {
    if (name === "sandbox") return this.sandbox || null
    return null
  }

  getBoundingClientRect(): Record<string, number> {
    return {
      width: 10,
      height: 16,
      top: 0,
      left: 0,
      right: 10,
      bottom: 16,
      x: 0,
      y: 0,
    }
  }

  querySelectorAll(): { length: number } {
    return new NodeList(this.childCount)
  }
}

class HTMLElement extends Element {}
class HTMLDivElement extends HTMLElement {}

class NodeList {
  readonly length: number;
  [index: number]: unknown

  constructor(length = 0) {
    this.length = length
  }
}

function makeElement(tag: string): Element {
  if (tag === "div") return new HTMLDivElement()
  return new HTMLElement()
}

function makeJsaIframe(): Element {
  const iframe = makeElement("iframe")
  iframe.tagName = "IFRAME"
  iframe.sandbox = IFRAME_SANDBOX
  const meta = makeElement("meta")
  meta.getAttribute = (name: string) =>
    name === "content" ? CSP_CONTENT : null
  iframe.contentDocument = {
    querySelector: (selector: string) =>
      selector.includes("Content-Security-Policy") ? meta : null,
  }
  iframe.contentWindow = {
    document: iframe.contentDocument,
    self: {},
  }
  return iframe
}

function makeDocument(): Document {
  const children: Array<Element> = []
  const body = {
    get children() {
      return children
    },
    appendChild(element: Element) {
      children.push(element)
      return element
    },
    removeChild(element: Element) {
      const index = children.indexOf(element)
      if (index !== -1) children.splice(index, 1)
      return element
    },
  }
  const jsaIframe = makeJsaIframe()
  const document = {
    body,
    createElement(tag: string): Element {
      const element = makeElement(tag)
      element.tagName = tag.toUpperCase()
      if (tag === "iframe") {
        element.srcdoc = ""
        element.contentWindow = null
        element.contentDocument = null
      }
      return element
    },
    querySelectorAll(): NodeList {
      const list = new NodeList(children.length)
      if (children.length > 0) list[0] = children[0]
      return list
    },
    querySelector(_selector: string): unknown {
      return null
    },
  }
  document.querySelector = (selector: string) =>
    selector === "#jsa" ? jsaIframe : null
  return document as unknown as Document
}

function evaluateChallenge(script: string): Promise<unknown> {
  const sandbox: Record<string, unknown> = {}
  vm.createContext(sandbox)
  vm.runInContext(
    "this.window = globalThis; this.self = globalThis; this.top = globalThis;"
      + "Object.defineProperty(globalThis, Symbol.toStringTag, { value: 'Window' });"
      + "this.__DDG_BE_VERSION__ = 'v'; this.__DDG_FE_CHAT_HASH__ = 'h';",
    sandbox,
  )
  sandbox.navigator = { userAgent: BROWSER_USER_AGENT, webdriver: false }
  sandbox.document = makeDocument()
  sandbox.HTMLDivElement = HTMLDivElement
  sandbox.HTMLElement = HTMLElement
  sandbox.Element = Element
  sandbox.NodeList = NodeList
  sandbox.getComputedStyle = () => ({
    getPropertyValue: () => "inline-block",
  })
  const result: unknown = vm.runInContext(script, sandbox, { timeout: 1000 })
  return Promise.resolve(result)
}

function formatStack(error: Error, maxFrames = MAX_FRAMES): string {
  if (!error.stack) return "no-stack"
  const message = error.message || "Unknown"
  const lines = error.stack.split("\n")
  const start = lines[0].includes(message) ? 1 : 0
  const frames = lines
    .slice(start, start + maxFrames)
    .map((line) => line.trim())
    .join("\n")
  const rest = lines.length - start - maxFrames
  return frames + (rest > 0 ? `\n... (${rest} more frames omitted)` : "")
}

function sha256Base64(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64")
}

interface ChallengeResult {
  client_hashes: Array<unknown>
  meta?: Record<string, unknown>
  [key: string]: unknown
}

export async function solveVqdChallenge(
  token: string,
  options: SolveVqdChallengeOptions,
): Promise<string> {
  const now = options.now ?? Date.now
  const script = Buffer.from(token, "base64").toString("utf8")
  const started = now()
  const raw = await evaluateChallenge(script)
  if (typeof raw !== "object" || raw === null || !("client_hashes" in raw)) {
    throw new TypeError("Upstream VQD challenge returned an unexpected shape")
  }
  const challenge = raw as ChallengeResult
  if (!Array.isArray(challenge.client_hashes)) {
    throw new TypeError("Upstream VQD challenge returned an unexpected shape")
  }

  const clientHashes = challenge.client_hashes.map((value) =>
    sha256Base64(String(value)),
  )
  const meta = {
    ...challenge.meta,
    origin: options.origin,
    stack: formatStack(new Error()),
    duration: String(now() - started),
  }
  const solved = {
    ...challenge,
    client_hashes: clientHashes,
    meta,
  }
  return Buffer.from(JSON.stringify(solved), "utf8").toString("base64")
}
