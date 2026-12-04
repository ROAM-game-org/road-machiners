export function createNode(tag: string, text = '', className = ''): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
export function readToken(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value) throw new Error(`Missing style token ${name}`);
  return value;
}
export function readSize(name: string): number { return parseFloat(readToken(name)); }
export function queryAll(selector: string): HTMLElement[] { return [...document.querySelectorAll<HTMLElement>(selector)]; }
export function getElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element ${id}`);
  return node;
}
