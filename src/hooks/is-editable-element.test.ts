import { describe, expect, it } from 'vitest';
import { isEditableElement } from './is-editable-element';

function element(html: string): Element {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild as Element;
}

describe('isEditableElement', () => {
  it.each([
    ['a text input', '<input type="text">', true],
    ['an input without a type', '<input>', true],
    ['a search input', '<input type="search">', true],
    ['a textarea', '<textarea></textarea>', true],
    ['a select', '<select><option>a</option></select>', true],
    ['a checkbox', '<input type="checkbox">', false],
    ['a radio', '<input type="radio">', false],
    ['a button input', '<input type="button">', false],
    ['a button', '<button>Go</button>', false],
    ['a div', '<div></div>', false],
  ])('should treat %s as editable: %s', (_name, html, expected) => {
    expect(isEditableElement(element(html))).toBe(expected);
  });

  it('should treat a missing element as not editable', () => {
    expect(isEditableElement(null)).toBe(false);
  });

  it('should treat contenteditable="true" as editable', () => {
    const target = element('<div contenteditable="true"></div>');
    // jsdom does not implement isContentEditable.
    Object.defineProperty(target, 'isContentEditable', { value: true });

    expect(isEditableElement(target)).toBe(true);
  });

  it('should treat contenteditable="false" as not editable', () => {
    const target = element('<div contenteditable="false"></div>');
    Object.defineProperty(target, 'isContentEditable', { value: false });

    expect(isEditableElement(target)).toBe(false);
  });
});
