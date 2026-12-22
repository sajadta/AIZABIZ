/**
 * Returns true when running inside an automated test runner (`node --test`).
 * Prevents tests from mutating workspace state files or sending real external notifications.
 */
export function isRunningUnderTest(): boolean {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      process.env.NODE_ENV === 'test' ||
      process.argv.some((a) => a === '--test' || a.endsWith('.test.ts') || a.endsWith('.test.js')),
  );
}
