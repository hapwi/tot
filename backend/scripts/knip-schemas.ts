// @effect-diagnostics nodeBuiltinImport:off - Knip and the TypeScript compiler host use synchronous Node paths.
import * as NodePath from "node:path";
import type { Preprocessor } from "knip";
import { API, SymbolFlags, isStringLiteralType } from "typescript/sync";

const schemaTypeId = "~effect/Schema/Schema";

const preprocess: Preprocessor = (options) => {
  const categories = ["exports", "nsExports", "duplicates"] as const;
  const files = new Set<string>();
  for (const category of categories) {
    for (const [file, issues] of Object.entries(options.issues[category])) {
      if (Object.keys(issues).length) files.add(file);
    }
  }
  if (files.size === 0) return options;
  using api = new API();
  using snapshot = api.createSnapshot({
    openFiles: [...files].map((file) => NodePath.resolve(options.cwd, file)),
  });
  for (const filePath of files) {
    const path = NodePath.resolve(options.cwd, filePath);
    const project = snapshot.getDefaultProjectForFile(path);
    if (!project) continue;
    const { checker, program } = project;
    const source = program.getSourceFile(path);
    const module = source && checker.getSymbolAtLocation(source);
    if (!source || !module) continue;
    const schemas = new Set(
      checker.getExportsOfModule(module).flatMap((symbol) => {
        const exported =
          symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        const target =
          exported.flags & SymbolFlags.Value
            ? exported
            : checker.resolveName(symbol.name, SymbolFlags.Value, source, false);
        if (!target) return [];
        const type = checker.getTypeOfSymbol(target);
        const marker = checker.getPropertyOfType(type, schemaTypeId);
        if (!marker) return [];
        const markerType = checker.getTypeOfSymbolAtLocation(marker, source);
        return isStringLiteralType(markerType) && markerType.value === schemaTypeId
          ? [symbol.name]
          : [];
      }),
    );
    for (const category of categories) {
      const issues = options.issues[category][filePath];
      if (!issues) continue;
      for (const [key, issue] of Object.entries(issues)) {
        const symbols = issue.symbols ?? [{ symbol: issue.symbol }];
        if (symbols.length > 0 && symbols.every(({ symbol }) => schemas.has(symbol))) {
          delete issues[key];
          options.counters[category]--;
        }
      }
      if (Object.keys(issues).length === 0) delete options.issues[category][filePath];
    }
  }
  return options;
};

export default preprocess;
