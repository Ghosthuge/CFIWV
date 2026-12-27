/**
 * Keys of the retired L3 (whole-view) layout entries.
 *
 * The L3 presentation is gone, but a project may still carry `arch:band:*` / `arch:module:*`
 * coordinates that its author dragged into place. They are kept (never renamed, never
 * pruned by a layout save) so a future framework view can reuse them; nothing reads them
 * for geometry any more.
 */

export const ARCH_BAND_KEY_PREFIX = 'arch:band:';
export const ARCH_MODULE_KEY_PREFIX = 'arch:module:';

export function archBandKey(layer: string): string {
    return ARCH_BAND_KEY_PREFIX + layer;
}

/** The persisted key keeps the whole symbol, e.g. `arch:module:group:g-host`. */
export function archModuleKey(sym: string): string {
    return ARCH_MODULE_KEY_PREFIX + sym;
}

export function isArchLayoutKey(key: string): boolean {
    return key.startsWith(ARCH_BAND_KEY_PREFIX) || key.startsWith(ARCH_MODULE_KEY_PREFIX);
}
