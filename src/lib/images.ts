import { UpstreamResponseError } from "./errors"

export type ParsedImage =
  | {
      kind: "base64"
      mimeType: string
      base64: string
      dataUri: string
    }
  | {
      kind: "url"
      url: string
    }

export type ImageResponseFormat = "url" | "b64_json"

export type OpenAIImage = { url: string } | { b64_json: string }

const DATA_URI_PATTERN = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi
const MARKDOWN_IMAGE_PATTERN =
  /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
const HTML_IMAGE_PATTERN = /<img\s[^>]*src\s*=\s*["']([^"']+)["'][^>]*>/gi
const BARE_IMAGE_URL_PATTERN =
  /https?:\/\/[^\s"'<>()]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg)(?:\?[^\s"'<>()]*)?/gi

interface Candidate {
  index: number
  raw: string
}

function collect(
  pattern: RegExp,
  text: string,
  target: { candidates: Array<Candidate>; group: 0 | 1 },
): void {
  for (const match of text.matchAll(pattern)) {
    const raw = target.group === 0 ? match[0] : match[1]
    target.candidates.push({ index: match.index, raw })
  }
}

function parseDataUri(raw: string): ParsedImage | undefined {
  const trimmed = raw.trim()
  const comma = trimmed.indexOf(",")
  if (!trimmed.toLowerCase().startsWith("data:image/") || comma === -1) {
    return undefined
  }
  const header = trimmed.slice("data:".length, comma)
  const base64 = trimmed.slice(comma + 1).replaceAll(/\s+/g, "")
  if (!header.toLowerCase().endsWith(";base64") || base64 === "") {
    return undefined
  }
  if (!/^[a-z0-9+/=]+$/i.test(base64)) return undefined

  const mimeType = header.slice(0, -";base64".length).toLowerCase()
  return {
    kind: "base64",
    mimeType,
    base64,
    dataUri: `data:${mimeType};base64,${base64}`,
  }
}

function parseUrl(raw: string): ParsedImage | undefined {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return undefined
  return { kind: "url", url: trimmed }
}

/**
 * Extracts inline images from a chat response: markdown images, `<img src>`
 * tags, bare data URIs and bare image-file URLs, in the order they appear.
 */
export function parseInlineImages(text: string): Array<ParsedImage> {
  const candidates: Array<Candidate> = []
  collect(DATA_URI_PATTERN, text, { candidates, group: 0 })
  collect(MARKDOWN_IMAGE_PATTERN, text, { candidates, group: 1 })
  collect(HTML_IMAGE_PATTERN, text, { candidates, group: 1 })
  collect(BARE_IMAGE_URL_PATTERN, text, { candidates, group: 0 })
  candidates.sort((left, right) => left.index - right.index)

  const seen = new Set<string>()
  const images: Array<ParsedImage> = []
  for (const candidate of candidates) {
    const image = parseDataUri(candidate.raw) ?? parseUrl(candidate.raw)
    if (image === undefined) continue

    const key =
      image.kind === "url" ? `url:${image.url}` : `b64:${image.dataUri}`
    if (seen.has(key)) continue
    seen.add(key)
    images.push(image)
  }
  return images
}

export function firstInlineImage(text: string): ParsedImage | undefined {
  return parseInlineImages(text)[0]
}

export function imageToOpenAI(
  image: ParsedImage,
  responseFormat?: ImageResponseFormat,
): OpenAIImage {
  if (responseFormat === "url") {
    return { url: image.kind === "url" ? image.url : image.dataUri }
  }
  if (image.kind === "base64") return { b64_json: image.base64 }
  if (responseFormat === "b64_json") {
    throw new UpstreamResponseError(
      "Upstream returned an image URL; b64_json is not available for a URL-only image",
    )
  }
  return { url: image.url }
}
