// Small helpers shared by all parts of the page.

export const $ = (selector) => document.querySelector(selector);

export function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function button(text, onclick, className) {
  const node = el('button', className, text);
  node.type = 'button';
  node.onclick = onclick;
  return node;
}

export function link(text, url) {
  const node = el('a', '', text);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noreferrer noopener';
  return node;
}

/** Appends text with clickable addresses. */
export function appendText(parent, text) {
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]']/g)) {
    parent.append(text.slice(last, match.index), link(match[0], match[0]));
    last = match.index + match[0].length;
  }
  parent.append(text.slice(last));
}

export const toLogin = () => location.replace('login.html');

/** Calls the server. Throws an error with a message for the person using the page. */
export async function request(action, data = {}) {
  let res;
  try {
    res = await fetch(`api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  } catch {
    throw new Error('The server cannot be reached.');
  }
  if (res.status === 401) toLogin();
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.error ?? `Request failed (${res.status}).`);
  return result;
}
