const MODIFIER_NAMES: Readonly<Record<string, string>> = {
    Control: 'Ctrl',
    Primary: 'Ctrl',
    Super: 'Super',
    Alt: 'Alt',
    Shift: 'Shift',
};

/**
 * A GTK accelerator for people: '<Shift><Control>Delete' -> 'Shift+Ctrl+Delete'.
 * An empty or missing one is `disabledText`.
 */
export function formatAccelerator(accel: string | undefined, disabledText: string): string {
    if (!accel) return disabledText;
    const parts: string[] = [];
    const key = accel.replace(/<(\w+)>/g, (_match, mod: string) => {
        parts.push(MODIFIER_NAMES[mod] ?? mod);
        return '';
    });
    // Media and remote keys: 'XF86Back' -> 'Back'.
    const name = key.replace(/^XF86/, '');
    parts.push(name.length === 1 ? name.toUpperCase() : name);
    return parts.join('+');
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
    control: 'control',
    ctrl: 'control',
    ctl: 'control',
    primary: 'control',
    shift: 'shift',
    alt: 'alt',
    mod1: 'alt',
    super: 'super',
    mod4: 'super',
    meta: 'meta',
    hyper: 'hyper',
};

/**
 * One spelling per accelerator, to tell whether two are the same keys:
 * '<Super><Shift>Home' and '<Shift><Super>home' both -> '<shift><super>home'.
 */
export function normalizeAccelerator(accel: string): string {
    const mods = new Set<string>();
    const key = accel.replace(/<(\w+)>/g, (_match, mod: string) => {
        const lower = mod.toLowerCase();
        mods.add(MODIFIER_ALIASES[lower] ?? lower);
        return '';
    });
    return (
        [...mods]
            .sort()
            .map(mod => `<${mod}>`)
            .join('') + key.toLowerCase()
    );
}

/**
 * The bindings with every accelerator in `taken` removed, keeping only the
 * keys that changed: {key: accelerators left}.
 */
export function withoutAccelerators(
    bindings: Readonly<Record<string, readonly string[]>>,
    taken: readonly string[],
): Record<string, string[]> {
    const takenSet = new Set(taken.filter(Boolean).map(normalizeAccelerator));
    const changed: Record<string, string[]> = {};
    for (const [key, accels] of Object.entries(bindings)) {
        const left = accels.filter(accel => !takenSet.has(normalizeAccelerator(accel)));
        if (left.length !== accels.length) changed[key] = left;
    }
    return changed;
}
