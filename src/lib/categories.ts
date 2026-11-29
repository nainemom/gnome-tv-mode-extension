export interface CategoryRow {
    /** Untranslated title (translated when shown). */
    readonly title: string;
    /** freedesktop.org main categories that put an app in this row. */
    readonly categories: readonly string[];
}

/**
 * Home screen rows, in order. An app goes in the first row whose
 * freedesktop categories it has; apps that match none go in the last row.
 */
export const CATEGORY_ROWS: readonly CategoryRow[] = [
    {title: 'Games', categories: ['Game']},
    {title: 'Media', categories: ['AudioVideo', 'Audio', 'Video', 'Graphics']},
    {title: 'Internet', categories: ['Network']},
    {title: 'Productivity', categories: ['Office', 'Development', 'Education', 'Science']},
    {title: 'System & Tools', categories: ['Utility', 'System', 'Settings']},
];

/**
 * Sorts items into the category rows: one list per CATEGORY_ROWS entry,
 * same order. `categoriesOf` gives an item's Categories value from its
 * desktop file ('Game;ArcadeGame;'), if any.
 */
export function groupByCategory<T>(
    items: Iterable<T>,
    categoriesOf: (item: T) => string | null | undefined,
): T[][] {
    const rows = CATEGORY_ROWS.map((): T[] => []);
    const last = rows.length - 1;
    for (const item of items) {
        const cats = (categoriesOf(item) ?? '').split(';');
        const i = CATEGORY_ROWS.findIndex(row => row.categories.some(c => cats.includes(c)));
        rows[i === -1 ? last : i]?.push(item);
    }
    return rows;
}
