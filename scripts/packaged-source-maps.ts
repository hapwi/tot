const INLINE_SOURCE_MAP =
  /^[\t ]*\/\/[#@][\t ]*sourceMappingURL\s*=\s*data:|\/\*[#@][\t ]*sourceMappingURL\s*=\s*data:/m;

export function assertNoInlineSourceMap(name: string, bytes: Buffer) {
  if (/\.(?:[cm]?js|css)$/i.test(name) && INLINE_SOURCE_MAP.test(bytes.toString("utf8")))
    throw new Error(`Packaged build output contains an inline source map: ${name}`);
}
