import { Stack, Text } from '@primer/react';
import type { Ref } from 'react';
import { SearchField } from './search-field';

type ShortcutSearchProps = {
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
};

/** The search field above a list of keyboard shortcuts. */
export function ShortcutSearch({ value, onChange, ref }: ShortcutSearchProps) {
  return <SearchField ref={ref} label="Search shortcuts by action or key" value={value} onChange={onChange} />;
}

export function NoShortcutsFound() {
  return (
    <Stack align="center" padding="normal">
      <Text weight="semibold">Your search didn&apos;t match any shortcuts.</Text>
    </Stack>
  );
}
