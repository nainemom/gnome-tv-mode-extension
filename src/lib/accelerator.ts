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
    parts.push(key.length === 1 ? key.toUpperCase() : key);
    return parts.join('+');
}
