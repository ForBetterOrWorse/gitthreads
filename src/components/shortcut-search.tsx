import { SearchIcon } from '@primer/octicons-react';
import { Stack, Text, TextInput } from '@primer/react';
import type { Ref } from 'react';

const SEARCH_LABEL = 'Search shortcuts by action or key';

type ShortcutSearchProps = {
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
};

/** The search field above a list of keyboard shortcuts. */
export function ShortcutSearch({ value, onChange, ref }: ShortcutSearchProps) {
  return <TextInput ref={ref} block leadingVisual={SearchIcon} aria-label={SEARCH_LABEL} placeholder={SEARCH_LABEL} value={value} onChange={(event) => onChange(event.target.value)} />;
}

export function NoShortcutsFound() {
  return (
    <Stack align="center" padding="normal">
      <Text weight="semibold">Your search didn&apos;t match any shortcuts.</Text>
    </Stack>
  );
}
