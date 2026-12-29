/**
 * Ports from 1024 up that no browser opens, because other programs talk there in ways of their own: the standard's list
 * (fetch.spec.whatwg.org, "bad port"). Node's own web client goes by it, too, but Windows hands these out like any other.
 */
const REFUSED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
export const browsersOpen = (port: number): boolean => Number.isInteger(port) && port >= 1024 && port <= 65535 && !REFUSED.has(port);
