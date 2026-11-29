/**
 * Prints the results the test runner extension wrote, and exits 1 unless
 * every test passed.
 *
 *   gjs -m report.js results.json
 */
import Gio from 'gi://Gio';
import system from 'system';

interface Result {
    readonly name: string;
    readonly ok: boolean;
    readonly ms: number;
    readonly error?: string;
}

function isResult(value: unknown): value is Result {
    return (
        typeof value === 'object' &&
        value !== null &&
        'name' in value &&
        typeof value.name === 'string' &&
        'ok' in value &&
        typeof value.ok === 'boolean' &&
        'ms' in value &&
        typeof value.ms === 'number'
    );
}

const path = system.programArgs[0];
if (!path) {
    printerr('usage: report.js <results.json>');
    system.exit(2);
}
const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
const results = Array.isArray(parsed) ? parsed.filter(isResult) : [];

for (const result of results) {
    print(`${result.ok ? '  ✓' : '  ✗'} ${result.name} (${result.ms} ms)`);
    if (result.error) print(`      ${result.error.replaceAll('\n', '\n      ')}`);
}
const failed = results.filter(result => !result.ok).length;
print(`${results.length - failed} passed, ${failed} failed`);
system.exit(failed === 0 && results.length > 0 ? 0 : 1);
