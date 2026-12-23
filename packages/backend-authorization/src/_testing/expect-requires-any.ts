import { Type } from "@nestjs/common";
import { AuthorizationCall, authorizationOutcome, testPlayer } from "./authorization-outcome";

/**
 * Checks the marker of `target.prototype[method]` against one permission rule:
 * an anonymous caller gets `UNAUTHENTICATED`, a player without permissions
 * (and one holding only `refused`) gets `PERMISSION_DENIED`, and a player
 * holding any one of `permissions` is let in. Throws with every mismatch.
 */
export async function expectRequiresAny<T>(
  target: Type<T>,
  method: keyof T & string,
  permissions: readonly string[],
  { refused = [], ...call }: Omit<AuthorizationCall, "user"> & { refused?: readonly string[] } = {}
): Promise<void> {
  const expected: [string, unknown, string][] = [
    ["anonymous", undefined, "UNAUTHENTICATED"],
    ["no permissions", testPlayer([]), "PERMISSION_DENIED"],
    ...(refused.length
      ? [
          [`only ${refused.join(", ")}`, testPlayer([...refused]), "PERMISSION_DENIED"] as [
            string,
            unknown,
            string,
          ],
        ]
      : []),
    ...permissions.map((p) => [p, testPlayer([p]), "allowed"] as [string, unknown, string]),
  ];
  const mismatches: string[] = [];
  for (const [label, user, outcome] of expected) {
    const actual = await authorizationOutcome(target, method, { ...call, user });
    if (actual !== outcome) mismatches.push(`${label}: expected ${outcome}, got ${actual}`);
  }
  if (mismatches.length) {
    throw new Error(`${target.name}.${method}: ${mismatches.join("; ")}`);
  }
}
