import { Stack, Text, ToggleSwitch } from '@primer/react';
import { useId, type ReactNode } from 'react';
import { SettingSaveError } from './setting-save-error';
import styles from './setting-switch-list.module.css';

type SettingSwitchListProps = {
  /**
   * How a list inside another row sits: `indented` puts its rows under the parent's label, and
   * `blocks` keeps them level with the parent. Without it, the list is the outer bordered box.
   */
  nesting?: 'indented' | 'blocks';
  children: ReactNode;
};

export function SettingSwitchList({ nesting, children }: SettingSwitchListProps) {
  return <ul className={styles[nesting ?? 'box']}>{children}</ul>;
}

type SettingSwitchRowProps = {
  label: string;
  /** Pass one when another row's switch includes this label in its name. */
  labelId?: string;
  /** Ids of the text read before the label, so a switch reads as "acme frontend". */
  contextIds?: string[];
  caption?: string;
  icon?: ReactNode;
  strong?: boolean;
  checked: boolean;
  failed?: boolean;
  onChange: (checked: boolean) => void;
  /** Rows nested under this one. */
  children?: ReactNode;
};

export function SettingSwitchRow({ label, labelId: givenLabelId, contextIds = [], caption, icon, strong = false, checked, failed = false, onChange, children }: SettingSwitchRowProps) {
  const ownLabelId = useId();
  const labelId = givenLabelId ?? ownLabelId;
  const captionId = useId();
  const errorId = useId();
  const descriptionIds = [...(caption ? [captionId] : []), ...(failed ? [errorId] : [])];

  return (
    <li>
      <Stack gap="none">
        <Stack direction="horizontal" align={caption ? 'start' : 'center'} justify="space-between" gap="spacious">
          <Stack.Item grow className={styles.text}>
            <Stack gap="tight">
              <Stack direction="horizontal" align="center" gap="condensed">
                {icon ? <span className={styles.icon}>{icon}</span> : null}
                <Text id={labelId} size="medium" weight={strong ? 'semibold' : 'normal'}>
                  {label}
                </Text>
              </Stack>
              {caption ? (
                <Text id={captionId} size="small" className={styles.caption}>
                  {caption}
                </Text>
              ) : null}
            </Stack>
          </Stack.Item>
          <Stack.Item shrink={false}>
            <ToggleSwitch aria-labelledby={[...contextIds, labelId].join(' ')} aria-describedby={descriptionIds.length > 0 ? descriptionIds.join(' ') : undefined} size="small" checked={checked} onChange={onChange} />
          </Stack.Item>
        </Stack>
        <SettingSaveError id={errorId} failed={failed} />
      </Stack>
      {children}
    </li>
  );
}
