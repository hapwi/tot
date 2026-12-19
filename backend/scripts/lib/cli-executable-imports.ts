// @effect-diagnostics nodeBuiltinImport:off
import * as NodeModule from "node:module";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";

/**
 * Inside a Node single-executable, `import` statements and `import()` can only
 * resolve built-in modules; any file-backed specifier throws at module
 * evaluation (static) or at first use (dynamic). External packages therefore
 * have to be reached through `createRequire`, which reads the real filesystem
 * in every runtime.
 */
export function findEsmImportsOfExternalPackages(source: string): ReadonlyArray<string> {
  const specifiers = new Set<string>();
  using api = new API();
  using module = api.createSourceFile("bundle.mjs", source);
  const visit = (node: ts.Node): void => {
    const dynamic =
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const specifierNode =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : dynamic
          ? node.arguments[0]
          : undefined;
    if (specifierNode && ts.isStringLiteralLikeNode(specifierNode)) {
      const specifier = specifierNode.text;
      // Multi-runtime SDKs can retain optional Bun imports. Those are runtime
      // built-ins, not packages to stage beside the executable. Static imports
      // still fail here because Node would evaluate them unconditionally.
      const runtimeBuiltin =
        NodeModule.isBuiltin(specifier) || (dynamic && specifier.startsWith("bun:"));
      if (!runtimeBuiltin && !specifier.startsWith("./") && !specifier.startsWith("../")) {
        specifiers.add(specifier);
      }
    }
    node.forEachChild(visit);
  };
  visit(module.sourceFile);
  return [...specifiers].sort();
}
