// @nestjs/common loads reflect-metadata (the Reflect metadata API used below).
import { DynamicModule, Type } from "@nestjs/common";
import { MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants";

/** The shapes a Nest module can take in `imports`. */
type ModuleRef =
  | Type<unknown>
  | DynamicModule
  | Promise<DynamicModule>
  | { forwardRef: () => ModuleRef };

/** Same key as POLICY_META_KEY in @badman/backend-authorization. */
const POLICY_META_KEY = "badman:policy";

const isDynamic = (ref: unknown): ref is DynamicModule =>
  typeof ref === "object" && ref !== null && "module" in ref;

/**
 * Every controller a module registers, also through the modules it imports.
 * Async because an import can be a Promise<DynamicModule> (e.g. ConfigModule.forRoot).
 */
export async function moduleControllers(
  root: ModuleRef,
  seen = new Set<unknown>()
): Promise<Type<unknown>[]> {
  const ref: unknown = await root;
  if (typeof ref === "object" && ref !== null && "forwardRef" in ref) {
    return moduleControllers((ref as { forwardRef: () => ModuleRef }).forwardRef(), seen);
  }
  if (!ref || seen.has(ref)) {
    return [];
  }
  if (typeof ref !== "function" && !isDynamic(ref)) {
    // Fail instead of silently missing the routes of an import this does not understand.
    throw new Error(`moduleControllers cannot read this import: ${String(ref)}`);
  }
  seen.add(ref);

  const moduleClass = isDynamic(ref) ? ref.module : (ref as Type<unknown>);
  const imports: ModuleRef[] = [
    ...(Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []),
    ...(isDynamic(ref) ? (ref.imports ?? []) : []),
  ];
  const controllers: Type<unknown>[] = [
    ...(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ?? []),
    ...(isDynamic(ref) ? (ref.controllers ?? []) : []),
  ];

  const imported: Type<unknown>[] = [];
  for (const child of imports) {
    imported.push(...(await moduleControllers(child, seen)));
  }
  return [...new Set([...controllers, ...imported])];
}

const isPublic = (holder: object) =>
  (Reflect.getMetadata(POLICY_META_KEY, holder) as { kind?: string } | undefined)?.kind ===
  "public";

/**
 * True when the controller is marked `@Public()` and none of its routes
 * overrides that with another marker. Only such controllers are safe in an
 * app that does not run the API's authorization guards.
 */
export function isPublicController(controller: Type<unknown>): boolean {
  if (!isPublic(controller)) {
    return false;
  }
  const prototype = controller.prototype as object;
  return (
    Object.getOwnPropertyNames(prototype)
      // Read the descriptor, so a getter on the prototype is not run.
      .map((name) => Object.getOwnPropertyDescriptor(prototype, name)?.value)
      .filter(
        (handler): handler is object =>
          typeof handler === "function" && Reflect.hasMetadata(PATH_METADATA, handler)
      )
      .every((handler) => !Reflect.hasOwnMetadata(POLICY_META_KEY, handler) || isPublic(handler))
  );
}
