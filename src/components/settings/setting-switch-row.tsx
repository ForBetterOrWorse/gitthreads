import { ToggleSwitch } from '@primer/react';
import { useId, type ReactNode } from 'react';
import { SettingRow } from './setting-row';
import { SettingSaveError } from './setting-save-error';

type SettingSwitchRowProps = {
  label: string;
  /** Pass one when another row's switch includes this label in its name. */
  labelId?: string;
  /** Ids of the text read before the label, so a switch reads as "acme frontend". */
  contextIds?: string[];
  description?: string;
  icon?: ReactNode;
  strong?: boolean;
  checked: boolean;
  failed?: boolean;
  onChange: (checked: boolean) => void;
  /** Rows nested under this one. */
  children?: ReactNode;
};

/** A `SettingRow` whose control is a switch. */
export function SettingSwitchRow({ label, labelId: givenLabelId, contextIds = [], description, icon, strong, checked, failed = false, onChange, children }: SettingSwitchRowProps) {
  const ownLabelId = useId();
  const labelId = givenLabelId ?? ownLabelId;
  const descriptionId = useId();
  const errorId = useId();
  const describedBy = [...(description ? [descriptionId] : []), ...(failed ? [errorId] : [])];

  return (
    <SettingRow
      label={label}
      labelId={labelId}
      description={description}
      descriptionId={descriptionId}
      icon={icon}
      strong={strong}
      control={<ToggleSwitch aria-labelledby={[...contextIds, labelId].join(' ')} aria-describedby={describedBy.length > 0 ? describedBy.join(' ') : undefined} size="small" checked={checked} onChange={onChange} />}
      message={<SettingSaveError id={errorId} failed={failed} />}
    >
      {children}
    </SettingRow>
  );
}
