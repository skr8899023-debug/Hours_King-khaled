/** Tiny DOM helpers. Deliberately not a framework. */
export declare function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, string>, children?: (Node | string)[]): HTMLElementTagNameMap[K];
export declare function $<T extends HTMLElement = HTMLElement>(selector: string, root?: ParentNode): T;
export declare function $$<T extends HTMLElement = HTMLElement>(selector: string, root?: ParentNode): T[];
/** Set text only when it changed — avoids layout churn in a 60 Hz HUD. */
export declare function setText(node: HTMLElement, value: string): void;
export declare function setWidth(node: HTMLElement, fraction: number): void;
export declare function show(node: HTMLElement, visible: boolean): void;
/** Announce a message to screen readers without moving focus. */
export declare function announce(message: string): void;
export declare function formatNumber(value: number, locale: string, digits?: number): string;
//# sourceMappingURL=dom.d.ts.map