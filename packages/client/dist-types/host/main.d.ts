/**
 * Host console — the operator's station during an event.
 *
 * Two rules shaped this file:
 *
 *  1. **No secret ever reaches the page beyond the session it authenticated
 *     for.** The operator password is posted once and never stored; what
 *     comes back is a short-lived session token kept in sessionStorage, out
 *     of the URL, out of the DOM, and out of the QR payload.
 *
 *  2. **Nothing destructive happens on a single click.** Restarting a race
 *     mid-heat and clearing a board are both one keystroke away from ruining
 *     an event, so both ask first.
 */
export {};
//# sourceMappingURL=main.d.ts.map