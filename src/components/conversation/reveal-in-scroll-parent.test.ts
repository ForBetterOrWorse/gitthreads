import { afterEach, describe, expect, it } from 'vitest';
import { revealInScrollParent } from './reveal-in-scroll-parent';

// jsdom does no layout, so each element gets a fixed box and a writable scrollTop.
function box(element: HTMLElement, top: number, bottom: number) {
  element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  let scrollTop = 0;
  Object.defineProperty(element, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
}

// The pane shows 100 to 500 and has 16px of bottom padding. The frame ends 20px below the section, like the checks box's padding and border below a check list.
function setup(sectionTop: number, sectionBottom: number) {
  const shell = document.createElement('div');
  shell.style.overflow = 'hidden';
  const pane = document.createElement('div');
  pane.style.overflowY = 'auto';
  pane.style.paddingBottom = '16px';
  const frame = document.createElement('div');
  const section = document.createElement('ul');
  frame.append(section);
  pane.append(frame);
  shell.append(pane);
  document.body.append(shell);
  box(shell, 0, 600);
  box(pane, 100, 500);
  box(frame, 50, sectionBottom + 20);
  box(section, sectionTop, sectionBottom);
  return { shell, pane, frame, section };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('revealInScrollParent', () => {
  it.each([
    { name: 'fits with its frame and the padding', top: 200, bottom: 400, scroll: 0 },
    { name: 'fits but its frame and the padding do not', top: 200, bottom: 480, scroll: 16 },
    { name: 'runs past the bottom', top: 300, bottom: 560, scroll: 96 },
    { name: 'is taller than the view', top: 300, bottom: 900, scroll: 200 },
  ])('should scroll the pane by $scroll when the section $name', ({ top, bottom, scroll }) => {
    const { pane, frame, section } = setup(top, bottom);
    revealInScrollParent(section, frame);
    expect(pane.scrollTop).toBe(scroll);
  });

  it('should leave the clipped app shell unscrolled', () => {
    const { shell, frame, section } = setup(300, 560);
    revealInScrollParent(section, frame);
    expect(shell.scrollTop).toBe(0);
  });
});
