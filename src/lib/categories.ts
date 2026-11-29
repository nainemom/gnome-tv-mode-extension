export interface CategoryRow {
    /** Untranslated title (translated when shown). */
    readonly title: string;
    /** freedesktop.org main categories that put an app in this row. */
    readonly categories: readonly string[];
}

/**
 * Home screen rows, in order. An app goes in the first row whose
 * freedesktop categories it has; the rest end up in "Other".
 */
export const CATEGORY_ROWS: readonly CategoryRow[] = [
    {title: 'Games', categories: ['Game']},
    {title: 'Media', categories: ['AudioVideo', 'Audio', 'Video']},
    {title: 'Internet', categories: ['Network']},
    {title: 'Development', categories: ['Development']},
    {title: 'Graphics', categories: ['Graphics']},
    {title: 'Office', categories: ['Office']},
    {title: 'Education & Science', categories: ['Education', 'Science']},
    {title: 'Utilities', categories: ['Utility']},
    {title: 'System & Settings', categories: ['System', 'Settings']},
];

export interface Grouped<T> {
    /** One list per CATEGORY_ROWS entry, same order. */
    readonly rows: readonly T[][];
    readonly other: readonly T[];
}

/**
 * Sorts items into the category rows. `categoriesOf` gives an item's
 * Categories value from its desktop file ('Game;ArcadeGame;'), if any.
 */
export function groupByCategory<T>(
    items: Iterable<T>,
    categoriesOf: (item: T) => string | null | undefined,
): Grouped<T> {
    const rows = CATEGORY_ROWS.map((): T[] => []);
    const other: T[] = [];
    for (const item of items) {
        const cats = (categoriesOf(item) ?? '').split(';');
        const i = CATEGORY_ROWS.findIndex(row => row.categories.some(c => cats.includes(c)));
        (rows[i] ?? other).push(item);
    }
    return {rows, other};
}
