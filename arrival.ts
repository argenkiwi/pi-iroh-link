// The addresses a tapped notification may open.

/**
 * An arrival address of Pi's: ids and pieces, at most a view, nothing encoded and no `.` or `..`, so it stays within Pi.
 * `web-client/site/__link/shell.js` has the same.
 */
export const ARRIVAL = /^\/at\/w\/[\w~-][\w.~-]*(\/[\w~-][\w.~-]*)*(\?view=[\w.-]+)?$/;
