/**
 * Before-destroy hook for the paranoid models of an event's tree (BAD-506): a destroy() stays a
 * hard delete, as it was before these models were paranoid. Only removing the event hides these
 * rows (see event-tree.ts). Without this, a sync clean-up would leave a hidden row whose unique
 * key blocks the record the next sync creates.
 *
 * A destroy with `hooks: false` skips this hook, so it must pass `force: true` itself.
 */
export function forceHardDestroy(options: { force?: boolean }): void {
  options.force = true;
}
