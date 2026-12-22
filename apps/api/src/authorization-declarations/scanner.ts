import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

/**
 * Finds every operation that must declare who may call it:
 * - GraphQL mutations (`@Mutation` from `@nestjs/graphql`);
 * - GraphQL queries (`@Query`) and field resolvers (`@ResolveField`), BAD-486;
 * - REST handlers (`@Get`, `@Post`, … from `@nestjs/common`) in a `@Controller`.
 *
 * Decorators are resolved through the file's imports, so aliases count and a
 * look-alike `@Public` from another module does not. An operation is marked
 * when the method, or else its class, carries `@Authorize`, `@Public`,
 * `@LoggedIn` or `@Authenticated` from `@badman/backend-authorization`
 * (contracts/authorization.md).
 *
 * Not seen: routes added through composite decorators (`applyDecorators`) or
 * inherited from a base class. None exist today; the runtime check in BAD-474
 * covers them.
 */
export type Marker = "Authorize" | "Public" | "LoggedIn" | "Authenticated";

export type OperationKind = "mutation" | "query" | "field" | "rest";

export interface Operation {
  /** `<path from repo root>#<Class>.<method>` */
  key: string;
  kind: OperationKind;
  marked: boolean;
  /** The effective marker: the method's, else the class's. */
  marker?: Marker;
  /** `@AllowAnonymous()` skips token validation, so no player is ever on the request. */
  allowAnonymous: boolean;
}

const AUTHORIZATION_MODULE = "@badman/backend-authorization";
const MARKERS = new Set<string>(["Authorize", "Public", "LoggedIn", "Authenticated"]);
const ALLOW_ANONYMOUS = new Set(["AllowAnonymous"]);
const CONTROLLER = new Set(["Controller"]);
const MUTATION = new Set(["Mutation"]);
const QUERY = new Set(["Query"]);
const RESOLVE_FIELD = new Set(["ResolveField"]);
const REST_METHODS = new Set([
  "Get",
  "Post",
  "Put",
  "Patch",
  "Delete",
  "All",
  "Head",
  "Options",
  "Search",
  "Sse",
]);
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".turbo",
  "coverage",
  "__tests__",
  "__integration__",
  "_testing",
]);

interface Imported {
  module: string;
  name: string;
}

/** Local name → imported module and name; a namespace import maps to name `*`. */
function importsOf(file: ts.SourceFile): Map<string, Imported> {
  const imports = new Map<string, Imported>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        imports.set(element.name.text, {
          module,
          name: (element.propertyName ?? element.name).text,
        });
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { module, name: "*" });
    }
  }
  return imports;
}

function decoratorsOf(node: ts.Node, imports: Map<string, Imported>): Imported[] {
  if (!ts.canHaveDecorators(node)) return [];
  return (ts.getDecorators(node) ?? []).flatMap((decorator) => {
    const expression = ts.isCallExpression(decorator.expression)
      ? decorator.expression.expression
      : decorator.expression;
    if (ts.isIdentifier(expression)) {
      return [imports.get(expression.text) ?? { module: "", name: expression.text }];
    }
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
      const namespace = imports.get(expression.expression.text);
      if (namespace?.name === "*") {
        return [{ module: namespace.module, name: expression.name.text }];
      }
    }
    return [];
  });
}

function namesFrom(decorators: Imported[], module: string, names: Set<string>): string[] {
  return decorators.filter((d) => d.module === module && names.has(d.name)).map((d) => d.name);
}

function kindOf(onMethod: Imported[], isController: boolean): OperationKind | undefined {
  if (namesFrom(onMethod, "@nestjs/graphql", MUTATION).length > 0) return "mutation";
  if (namesFrom(onMethod, "@nestjs/graphql", QUERY).length > 0) return "query";
  if (namesFrom(onMethod, "@nestjs/graphql", RESOLVE_FIELD).length > 0) return "field";
  if (isController && namesFrom(onMethod, "@nestjs/common", REST_METHODS).length > 0) {
    return "rest";
  }
  return undefined;
}

export function scanSource(path: string, source: string): Operation[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = importsOf(file);
  const operations: Operation[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const onClass = decoratorsOf(node, imports);
      const isController = namesFrom(onClass, "@nestjs/common", CONTROLLER).length > 0;
      const classMarker = namesFrom(onClass, AUTHORIZATION_MODULE, MARKERS)[0];
      const classAnonymous = namesFrom(onClass, AUTHORIZATION_MODULE, ALLOW_ANONYMOUS).length > 0;

      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member) || !member.name) continue;
        const onMethod = decoratorsOf(member, imports);
        const kind = kindOf(onMethod, isController);
        if (!kind) continue;

        const marker = (namesFrom(onMethod, AUTHORIZATION_MODULE, MARKERS)[0] ?? classMarker) as
          | Marker
          | undefined;
        operations.push({
          key: `${path}#${node.name.text}.${member.name.getText(file)}`,
          kind,
          marked: marker !== undefined,
          ...(marker ? { marker } : {}),
          allowAnonymous:
            classAnonymous || namesFrom(onMethod, AUTHORIZATION_MODULE, ALLOW_ANONYMOUS).length > 0,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(file);
  return operations;
}

/** The non-test TypeScript files under `apps/` and `packages/`, relative to the root. */
export function repositorySources(root: string): { path: string; source: string }[] {
  return ["apps", "packages"]
    .flatMap((dir) => sourceFiles(join(root, dir)))
    .map((file) => ({
      path: relative(root, file).split(sep).join("/"),
      source: readFileSync(file, "utf8"),
    }));
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) files.push(...sourceFiles(join(dir, entry.name)));
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !entry.name.endsWith(".spec.ts") &&
      !entry.name.endsWith(".test.ts")
    ) {
      files.push(join(dir, entry.name));
    }
  }
  return files;
}

/** Scans `apps/` and `packages/` under the repository root. */
export function scanRepository(root: string): Operation[] {
  return repositorySources(root).flatMap(({ path, source }) => scanSource(path, source));
}
