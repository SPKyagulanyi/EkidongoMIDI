/** The two DOM helpers every screen uses. */

/** The element with this id (throws if the page has none: a typo shows at once). */
export const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
};

/** Create an element with properties and children. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

/** Show a message line: `ok` styles it as a success. */
export function say(msgEl: HTMLElement, text: string, ok = false): void {
  msgEl.className = ok ? 'msg ok' : 'msg';
  msgEl.textContent = text;
}
