import { SearchIcon, XCircleFillIcon } from '@primer/octicons-react';
import { TextInput, useRefObjectAsForwardedRef, type TextInputProps } from '@primer/react';
import { useRef, type Ref } from 'react';

type SearchFieldProps = Omit<TextInputProps, 'ref' | 'value' | 'onChange' | 'aria-label' | 'leadingVisual' | 'trailingAction' | 'block' | 'placeholder'> & {
  /** The field's placeholder and accessible name. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
};

/** A search field with a button that clears it. `trailingVisual` shows only while the field is empty, where the button would be. */
export function SearchField({ label, value, onChange, ref, trailingVisual, ...props }: SearchFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useRefObjectAsForwardedRef(ref ?? null, inputRef);

  function handleClear() {
    onChange('');
    // The button goes away with the text, so focus returns to the field.
    inputRef.current?.focus();
  }

  return (
    <TextInput
      {...props}
      ref={inputRef}
      block
      leadingVisual={SearchIcon}
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      trailingVisual={value === '' ? trailingVisual : undefined}
      trailingAction={value === '' ? undefined : <TextInput.Action icon={XCircleFillIcon} aria-label="Clear search" onClick={handleClear} />}
    />
  );
}
