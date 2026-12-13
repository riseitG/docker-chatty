// Lets the children of a container be moved by dragging: with the mouse right
// away, on touch screens after a long press (a swipe still scrolls the list).

const MIN_DISTANCE = 5;
const LONG_PRESS = 350;

/** Calls onDrop(moved) after a drag. "dragging" of the returned object tells whether one is in progress. */
export function sortable(container, onDrop) {
  const state = { dragging: false };
  let item = null;
  let startX = 0;
  let timer = null;
  let touch = false;
  let moved = false;

  function begin() {
    state.dragging = true;
    item.classList.add('dragging');
  }

  function end() {
    clearTimeout(timer);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    const wasDragging = state.dragging;
    item.classList.remove('dragging');
    item = null;
    state.dragging = false;
    if (!wasDragging) return;
    // The click that follows a drag must not open or close a tab
    const swallow = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }), 50);
    onDrop(moved);
  }

  function move({ clientX: x }) {
    if (!state.dragging) {
      if (Math.abs(x - startX) < MIN_DISTANCE) return;
      if (touch) {
        end(); // a swipe, not a long press
        return;
      }
      begin();
    }
    const middle = (node) => node.getBoundingClientRect().left + node.offsetWidth / 2;
    // The neighbours move around the dragged item. It stays in the document
    // itself, otherwise touch events would stop arriving.
    while (item.nextElementSibling && x > middle(item.nextElementSibling)) {
      item.before(item.nextElementSibling);
      moved = true;
    }
    while (item.previousElementSibling && x < middle(item.previousElementSibling)) {
      item.after(item.previousElementSibling);
      moved = true;
    }
    const box = container.getBoundingClientRect();
    if (x < box.left + 30) container.scrollLeft -= 12;
    if (x > box.right - 30) container.scrollLeft += 12;
  }

  container.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || item) return;
    item = [...container.children].find((child) => child.contains(event.target)) ?? null;
    if (!item) return;
    startX = event.clientX;
    moved = false;
    touch = event.pointerType !== 'mouse';
    if (touch) timer = setTimeout(begin, LONG_PRESS);
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });

  // Once a long press has started a drag, the browser must not scroll or open a menu
  container.addEventListener('touchmove', (event) => {
    if (state.dragging) event.preventDefault();
  }, { passive: false });
  container.addEventListener('contextmenu', (event) => {
    if (item && touch) event.preventDefault();
  });
  return state;
}
