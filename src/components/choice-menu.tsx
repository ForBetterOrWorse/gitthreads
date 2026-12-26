import { ActionList, ActionMenu } from '@primer/react';

type ChoiceMenuProps<T extends string> = {
  /** Starts the button's accessible name, before the chosen option. */
  label: string;
  'aria-describedby'?: string;
  value: T;
  options: { value: T; label: string }[];
  size?: 'small' | 'medium';
  /** Fills its container's width. */
  block?: boolean;
  onChange: (value: T) => void;
};

/** One choice from a short, fixed list. Primer's `Select` opens the system's own menu, which doesn't match the app's other menus. */
export function ChoiceMenu<T extends string>({ label, 'aria-describedby': describedBy, value, options, size, block, onChange }: ChoiceMenuProps<T>) {
  const chosen = options.find((option) => option.value === value)?.label;

  return (
    <ActionMenu>
      <ActionMenu.Button type="button" size={size} block={block} alignContent="start" aria-label={`${label}: ${chosen}`} aria-describedby={describedBy}>
        {chosen}
      </ActionMenu.Button>
      <ActionMenu.Overlay>
        <ActionList selectionVariant="single">
          {options.map((option) => (
            <ActionList.Item key={option.value} selected={option.value === value} onSelect={() => onChange(option.value)}>
              {option.label}
            </ActionList.Item>
          ))}
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}
