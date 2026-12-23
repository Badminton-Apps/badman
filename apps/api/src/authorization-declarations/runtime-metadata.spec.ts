import "reflect-metadata";
import { POLICY_META_KEY } from "@badman/backend-authorization";
import { MODULE_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { AppModule } from "../app/app.module";

/**
 * The declaration scanner reads the source; this test reads what Nest sees: the
 * controllers and resolvers reachable from `AppModule`, and every REST route,
 * GraphQL mutation, query and field resolver on them, also those from a base
 * class or a composite decorator. Each must carry an authorization marker on the
 * method or its class (specs/041-s4-authorization-hygiene, T047 and BAD-486).
 * The guard refuses one without.
 */
const RESOLVER_TYPE_METADATA = "graphql:resolver_type";
const RESOLVER_PROPERTY_METADATA = "graphql:resolve_property";

type Kind = "mutation" | "query" | "field" | "rest";

type Klass = { name: string; prototype: object };
type ModuleRef =
  | Klass
  | { module: Klass; imports?: unknown[]; providers?: unknown[]; controllers?: unknown[] }
  | { forwardRef: () => unknown }
  | Promise<unknown>
  | undefined;

/**
 * Walks the module graph from `AppModule`. An import may be a promise of a
 * dynamic module (for example `ConfigModule.forRoot`); it is awaited, so its
 * controllers and providers are checked too. A promise that rejects fails the
 * test instead of skipping that module.
 */
async function collect() {
  const seen = new Set<unknown>();
  const classes = new Set<Klass>();

  const addClasses = (items: unknown[] | undefined) => {
    for (const item of items ?? []) {
      const klass =
        typeof item === "function" ? (item as Klass) : (item as { useClass?: Klass })?.useClass;
      if (klass) classes.add(klass as Klass);
    }
  };

  const visit = async (ref: ModuleRef): Promise<void> => {
    if (!ref) return;
    if (ref instanceof Promise) {
      return visit((await ref) as ModuleRef);
    }
    if ("forwardRef" in ref && typeof ref.forwardRef === "function") {
      return visit(ref.forwardRef() as ModuleRef);
    }
    if (seen.has(ref)) return;
    seen.add(ref);
    const dynamic = "module" in ref ? ref : undefined;
    const moduleClass = (dynamic?.module ?? ref) as Klass;
    const meta = (key: string) => Reflect.getMetadata(key, moduleClass) as unknown[] | undefined;

    addClasses(meta(MODULE_METADATA.CONTROLLERS));
    addClasses(meta(MODULE_METADATA.PROVIDERS));
    addClasses(dynamic?.controllers);
    addClasses(dynamic?.providers);
    for (const child of [...(meta(MODULE_METADATA.IMPORTS) ?? []), ...(dynamic?.imports ?? [])]) {
      await visit(child as ModuleRef);
    }
  };

  await visit(AppModule);
  return classes;
}

function operations(classes: Set<Klass>) {
  const found: { key: string; kind: Kind; marked: boolean }[] = [];
  for (const klass of classes) {
    const classMarked = Reflect.getMetadata(POLICY_META_KEY, klass) !== undefined;
    const names = new Set<string>();
    for (let proto = klass.prototype; proto && proto !== Object.prototype; ) {
      Object.getOwnPropertyNames(proto).forEach((n) => n !== "constructor" && names.add(n));
      proto = Object.getPrototypeOf(proto);
    }
    for (const name of names) {
      const descriptor = findDescriptor(klass.prototype, name);
      const handler = descriptor?.value;
      if (typeof handler !== "function") continue;
      const kind = kindOf(handler);
      if (!kind) continue;
      found.push({
        key: `${klass.name}.${name}`,
        kind,
        marked: classMarked || Reflect.getMetadata(POLICY_META_KEY, handler) !== undefined,
      });
    }
  }
  return found;
}

function kindOf(handler: object): Kind | undefined {
  const resolverType = Reflect.getMetadata(RESOLVER_TYPE_METADATA, handler);
  if (resolverType === "Mutation") return "mutation";
  if (resolverType === "Query") return "query";
  if (Reflect.getMetadata(RESOLVER_PROPERTY_METADATA, handler) === true) return "field";
  if (
    Reflect.getMetadata(PATH_METADATA, handler) !== undefined &&
    Reflect.getMetadata(METHOD_METADATA, handler) !== undefined
  ) {
    return "rest";
  }
  return undefined;
}

function findDescriptor(proto: object | null, name: string): PropertyDescriptor | undefined {
  for (let p = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    const descriptor = Object.getOwnPropertyDescriptor(p, name);
    if (descriptor) return descriptor;
  }
  return undefined;
}

describe("authorization markers at runtime", () => {
  let found: { key: string; kind: Kind; marked: boolean }[] = [];

  beforeAll(async () => {
    found = operations(await collect());
  });

  it("finds the API's routes, mutations, queries and field resolvers", () => {
    const count = (kind: Kind) => found.filter((o) => o.kind === kind).length;
    expect(count("mutation")).toBeGreaterThan(100);
    expect(count("rest")).toBeGreaterThan(10);
    expect(count("query")).toBeGreaterThan(60);
    expect(count("field")).toBeGreaterThan(100);
  });

  it("every route, mutation, query and field resolver has a marker", () => {
    expect(found.filter((o) => !o.marked).map((o) => o.key)).toEqual([]);
  });
});
